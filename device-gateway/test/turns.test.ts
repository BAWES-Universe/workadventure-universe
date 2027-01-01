// Spoken turns through the gateway, with a stand-in for Orbit and for the bot server: nothing here costs money.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { optionsFromEnv, startupProblem } from "../src/config.ts";
import { readDeviceMessage } from "../src/messages.ts";
import { DeviceGateway, type GatewayOptions } from "../src/server.ts";
import { maxBytesFor, maxFramesFor } from "../src/turns.ts";
import { FakeBot } from "./fakeBot.ts";
import { FakeOrbit } from "./fakeOrbit.ts";
import { TestDevice } from "./testDevice.ts";

let orbit: FakeOrbit;
let bot: FakeBot;
let gateway: DeviceGateway;
let url: string;
let addresses: { orbit: string; bot: string };
const devices: TestDevice[] = [];
const written: string[] = [];

async function startGateway(over: Partial<GatewayOptions> = {}): Promise<void> {
    await gateway?.close();
    gateway = new DeviceGateway({
        port: 0,
        host: "127.0.0.1",
        orbitUrl: addresses.orbit,
        botUrl: addresses.bot,
        token: "gateway-token",
        trustedProxies: 0,
        orbitTimeoutMs: 500,
        write: (line) => written.push(line),
        ...over,
        timings: { secondMs: 40, linkedPollMs: 10_000, ...over.timings },
        turnTimings: { retryMs: 10, ...over.turnTimings },
    });
    url = `ws://127.0.0.1:${await gateway.listen()}/v1`;
}

beforeEach(async () => {
    orbit = new FakeOrbit();
    bot = new FakeBot();
    addresses = { orbit: await orbit.listen(), bot: await bot.listen() };
    await startGateway();
});

afterEach(async () => {
    for (const device of devices.splice(0)) device.drop();
    await gateway.close();
    await orbit.close();
    await bot.close();
});

async function linked(publicKey?: string): Promise<TestDevice> {
    const who = new TestDevice(url);
    devices.push(who);
    who.signIn(await who.hello(publicKey));
    await who.next("linked");
    return who;
}

const SOUND = Buffer.from(Array.from({ length: 10_000 }, (_, at) => at % 251));
const sha = (value: Buffer) => createHash("sha256").update(value).digest("hex");
const TURN = "dev:AAAAAAAAAAAAAAAAAAAAAA";
const turnMessage = (over: Record<string, unknown> = {}) => ({
    t: "turn",
    turn: TURN,
    seat: "seat-1",
    bytes: SOUND.byteLength,
    sha256: sha(SOUND),
    seconds: 4,
    ...over,
});
const sendSound = (who: TestDevice, sound = SOUND, from = 0, to = sound.byteLength) => {
    for (let at = from; at < to; at += 4096) who.send(sound.subarray(at, Math.min(at + 4096, to)));
};

/** A turn handed over to the bot server. */
async function spoken(who: TestDevice, name = TURN): Promise<void> {
    who.send(turnMessage({ turn: name }));
    expect(await who.next("turn_go")).toEqual({ t: "turn_go", turn: name, have: 0 });
    sendSound(who);
    who.send({ t: "turn_end", turn: name });
    await until(() => bot.submitted.length > 0);
}

async function until(done: () => boolean, ms = 2000): Promise<void> {
    const end = Date.now() + ms;
    while (!done()) {
        if (Date.now() > end) throw new Error("never");
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const MP3 = Buffer.alloc(9000, 7);
const finished = () => {
    bot.answerSound = MP3;
    bot.move({
        state: "done",
        answer: { caption: "It is noon.", more: true, made: "page", needsOk: true },
        sound: { bytes: MP3.byteLength, sha256: sha(MP3) },
    });
};

async function answered(who: TestDevice): Promise<void> {
    expect(await who.next("answer")).toEqual({
        t: "answer",
        turn: TURN,
        caption: "It is noon.",
        more: true,
        made: "page",
        needsOk: true,
    });
    expect(await who.next("sound")).toEqual({ t: "sound", turn: TURN, bytes: 9000, sha256: sha(MP3), format: "mp3" });
    expect(await who.next("sound_end")).toEqual({ t: "sound_end", turn: TURN });
}

describe("a spoken turn", () => {
    it("is taken whole, handed over with its ticket, and answered with a caption and sound", async () => {
        const who = await linked();
        await spoken(who);
        expect(bot.submitted[0]).toEqual({ ticket: "bdu_ticket-1", sound: SOUND });
        expect(orbit.of("turn")[0]!.body).toMatchObject({
            seat: "seat-1",
            turn: TURN,
            contentHash: sha(SOUND),
            seconds: 4,
        });
        bot.move({ state: "heard" });
        expect(await who.next("turn_state")).toEqual({ t: "turn_state", turn: TURN, state: "heard" });
        bot.move({ state: "working" });
        expect((await who.next("turn_state")).state).toBe("working");
        finished();
        await answered(who);
        expect(Buffer.concat(who.sound)).toEqual(MP3);
        expect(who.sound.every((chunk) => chunk.byteLength <= 4096)).toBe(true);
        // Asked before each state, the caption and the sound
        expect(orbit.of("turn-live").length).toBe(4);
        who.send({ t: "turn_done", turn: TURN });
        await until(() => bot.told.includes("done"));
        who.send({ t: "turn_ask", turn: TURN });
        expect((await who.next("turn_no")).reason).toBe("unknown");
        expect(written.join("\n")).not.toContain("noon");
    });

    it("stays connected when a newer board says the answer played whole", async () => {
        const who = await linked();
        await spoken(who);
        finished();
        await answered(who);
        who.send({ t: "turn_done", turn: TURN, whole: 1 });
        await until(() => bot.told.includes("done?whole=1"));
        who.send({ t: "turn_ask", turn: TURN });
        expect((await who.next("turn_no")).reason).toBe("unknown");
    });

    it("goes on where it stopped when the link drops half way", async () => {
        const first = await linked();
        first.send(turnMessage());
        await first.next("turn_go");
        sendSound(first, SOUND, 0, 8192);
        await wait(50);
        first.drop();
        const again = await linked();
        again.send(turnMessage());
        expect(await again.next("turn_go")).toEqual({ t: "turn_go", turn: TURN, have: 8192 });
        sendSound(again, SOUND, 8192);
        again.send({ t: "turn_end", turn: TURN });
        await until(() => bot.submitted.length === 1);
        expect(bot.submitted[0]!.sound).toEqual(SOUND);
    });

    it.each(["after receipt", "during work", "with the answer ready"])(
        "is answered once when the link drops %s",
        async (when) => {
            const first = await linked();
            await spoken(first);
            if (when === "during work") {
                bot.move({ state: "working" });
                await first.next("turn_state");
            }
            first.drop();
            await wait(50);
            if (when === "with the answer ready") finished();
            const again = await linked();
            again.send({ t: "turn_ask", turn: TURN });
            if (when === "during work") expect((await again.next("turn_state")).state).toBe("working");
            if (when !== "with the answer ready") finished();
            await answered(again);
            expect(bot.submitted.length).toBe(1);
        }
    );

    it("sends nothing more to a board that is gone, and drops the recording after a while", async () => {
        await startGateway({ turnTimings: { keptMs: 100 } });
        const who = await linked();
        await spoken(who);
        who.drop();
        await until(() => bot.told.includes("stop"));
        expect(orbit.of("turn-live").length).toBe(0);
        const again = await linked();
        again.send({ t: "turn_ask", turn: TURN });
        expect((await again.next("turn_no")).reason).toBe("unknown");
    });

    it("sends nothing of a turn that is no longer live", async () => {
        const who = await linked();
        await spoken(who);
        orbit.live = false;
        finished();
        await until(() => bot.told.includes("stop"));
        await who.quiet();
        expect(who.sound).toEqual([]);
    });

    it("sends nothing when Orbit cannot be asked", async () => {
        const who = await linked();
        await spoken(who);
        orbit.faults.set("turn-live", { status: 500 });
        finished();
        await until(() => orbit.of("turn-live").length === 3);
        await who.quiet();
    });

    it("sends the answer once Orbit can be asked again, also to a board that asked meanwhile", async () => {
        const who = await linked();
        await spoken(who);
        orbit.faults.set("turn-live", { status: 500 });
        finished();
        await until(() => orbit.of("turn-live").length === 3);
        await who.quiet();
        who.send({ t: "turn_ask", turn: TURN });
        await who.quiet();
        orbit.faults.delete("turn-live");
        await answered(who);
    });

    it("asks again when Orbit's answer says neither yes nor no", async () => {
        const who = await linked();
        await spoken(who);
        orbit.faults.set("turn-live", { status: 200, times: 1 });
        finished();
        await answered(who);
    });

    it("says why when a restarted bot server cannot be handed the sound again", async () => {
        const who = await linked();
        await spoken(who);
        orbit.faults.set("turn", { status: 500, times: 1 });
        bot.forget();
        expect((await who.next("turn_no")).reason).toBe("busy");
    });

    it("keeps each stop of a turn that Orbit has not yet answered for", async () => {
        const who = await linked();
        orbit.faults.set("turn", { delayMs: 150, times: 1 });
        const next = "dev:BBBBBBBBBBBBBBBBBBBBBB";
        who.send(turnMessage());
        who.send({ t: "turn_stop", turn: TURN });
        who.send(turnMessage({ turn: next }));
        who.send({ t: "turn_stop", turn: next });
        await who.quiet(500);
    });

    it("closes a connection that sends an empty frame", async () => {
        const who = await linked();
        who.send(turnMessage());
        await who.next("turn_go");
        who.send(Buffer.alloc(0));
        expect(await who.closed()).toBe(1008);
    });

    it("takes no recording sent a few bytes at a time", async () => {
        const who = await linked();
        const recording = Buffer.alloc(16 * 1024);
        who.send(
            turnMessage({ bytes: recording.byteLength, sha256: createHash("sha256").update(recording).digest("hex") })
        );
        await who.next("turn_go");
        for (let i = 0; i <= maxFramesFor(recording.byteLength); i++) who.send(recording.subarray(i, i + 1));
        expect((await who.next("turn_no")).reason).toBe("failed");
    });

    it("sends nothing more once stopped", async () => {
        const who = await linked();
        await spoken(who);
        who.send({ t: "turn_stop", turn: TURN });
        await until(() => bot.told.includes("stop"));
        finished();
        await who.quiet();
    });

    it("holds nothing of a turn stopped while Orbit was still answering it", async () => {
        const who = await linked();
        orbit.faults.set("turn", { delayMs: 150, times: 1 });
        who.send(turnMessage());
        who.send({ t: "turn_stop", turn: TURN });
        await who.quiet(400);
        const next = "dev:BBBBBBBBBBBBBBBBBBBBBB";
        who.send(turnMessage({ turn: next }));
        expect((await who.next("turn_go")).turn).toBe(next);
    });

    it("tells the bot server again of a stop that overtook the sound", async () => {
        bot.submitDelayMs = 200;
        const who = await linked();
        who.send(turnMessage());
        await who.next("turn_go");
        sendSound(who);
        who.send({ t: "turn_end", turn: TURN });
        await until(() => bot.arriving === 1);
        who.send({ t: "turn_stop", turn: TURN });
        await until(() => bot.told.includes("stop"));
        await who.quiet();
    });

    it("stops what the bot server is working on before it shuts down", async () => {
        const who = await linked();
        await spoken(who);
        await gateway.close();
        expect(bot.told).toEqual(["stop"]);
    });

    it("waits at shutdown for a sound on its way, and stops it", async () => {
        bot.submitDelayMs = 200;
        const who = await linked();
        who.send(turnMessage());
        await who.next("turn_go");
        sendSound(who);
        who.send({ t: "turn_end", turn: TURN });
        await until(() => bot.arriving === 1);
        await gateway.close();
        expect(bot.told).toEqual(["stop"]);
    });

    it.each(["asks how it stands", "sends the turn again"])(
        "is answered to a board that comes back while the sound is on its way and %s",
        async (how) => {
            bot.submitDelayMs = 300;
            const first = await linked();
            first.send(turnMessage());
            await first.next("turn_go");
            sendSound(first);
            first.send({ t: "turn_end", turn: TURN });
            await until(() => bot.arriving === 1);
            first.drop();
            const again = await linked();
            if (how === "asks how it stands") again.send({ t: "turn_ask", turn: TURN });
            else {
                again.send(turnMessage());
                expect(await again.next("turn_go")).toEqual({ t: "turn_go", turn: TURN, have: SOUND.byteLength });
                again.send({ t: "turn_end", turn: TURN });
            }
            await until(() => bot.submitted.length === 1);
            finished();
            await answered(again);
            expect(bot.arriving).toBe(1);
        }
    );

    it("is answered to a board that comes back while the sound is handed over once more", async () => {
        const first = await linked();
        await spoken(first);
        bot.submitDelayMs = 300;
        bot.forget();
        await until(() => bot.arriving === 2);
        first.drop();
        const again = await linked();
        again.send({ t: "turn_ask", turn: TURN });
        await until(() => bot.submitted.length === 2);
        finished();
        await answered(again);
        expect(bot.arriving).toBe(2);
    });

    it("leaves a failed turn to the look that started when the board came back", async () => {
        const who = await linked();
        await spoken(who);
        orbit.faults.set("turn-live", { delayMs: 200, times: 2 });
        bot.move({ state: "failed" });
        await until(() => orbit.of("turn-live").length === 1);
        who.drop();
        const again = await linked();
        again.send({ t: "turn_ask", turn: TURN });
        expect((await again.next("turn_no")).reason).toBe("failed");
    });

    it("ends the one before when a new one starts", async () => {
        const who = await linked();
        await spoken(who);
        const next = "dev:BBBBBBBBBBBBBBBBBBBBBB";
        who.send(turnMessage({ turn: next }));
        expect((await who.next("turn_go")).turn).toBe(next);
        await until(() => bot.told.includes("stop"));
        finished();
        await who.quiet();
    });

    it.each(["no-brick", "too-long", "failed"])("says %s when Orbit does", async (reason) => {
        orbit.turnReason = reason;
        const who = await linked();
        who.send(turnMessage());
        expect(await who.next("turn_no")).toEqual({ t: "turn_no", turn: TURN, reason });
    });

    it("passes on why the answer failed", async () => {
        const who = await linked();
        await spoken(who);
        bot.move({ state: "failed", reason: "limit", resetsAt: "2027-01-01T00:00:00.000Z" });
        expect(await who.next("turn_no")).toEqual({
            t: "turn_no",
            turn: TURN,
            reason: "limit",
            resetsAt: "2027-01-01T00:00:00.000Z",
        });
    });

    it("refuses the same turn with other sound, and sound that is not what was said", async () => {
        const who = await linked();
        who.send(turnMessage());
        await who.next("turn_go");
        who.send(turnMessage({ sha256: sha(Buffer.from("other")) }));
        expect((await who.next("turn_no")).reason).toBe("failed");
        sendSound(who, Buffer.alloc(SOUND.byteLength, 1));
        who.send({ t: "turn_end", turn: TURN });
        expect((await who.next("turn_no")).reason).toBe("failed");
        expect(bot.submitted).toEqual([]);
    });

    it("refuses more bytes than the seconds allow, or than Orbit's longest", async () => {
        const who = await linked();
        who.send(turnMessage({ bytes: maxBytesFor(4) + 1 }));
        expect((await who.next("turn_no")).reason).toBe("too-long");
        orbit.longestSeconds = 10;
        who.send(turnMessage({ bytes: maxBytesFor(15) + 1, seconds: 500 }));
        expect((await who.next("turn_no")).reason).toBe("too-long");
    });

    it("says busy past what the gateway holds, and past a device's turns in ten minutes", async () => {
        await startGateway({ turnLimits: { maxHeldBytes: 15_000, perDevice: 3 } });
        const one = await linked("key-one");
        const two = await linked("key-two");
        one.send(turnMessage());
        await one.next("turn_go");
        two.send(turnMessage());
        expect((await two.next("turn_no")).reason).toBe("busy");
        one.send({ t: "turn_stop", turn: TURN });
        for (const letter of ["B", "C"]) {
            one.send(turnMessage({ turn: `dev:${letter.repeat(22)}` }));
            await one.next("turn_go");
        }
        one.send(turnMessage({ turn: `dev:${"D".repeat(22)}` }));
        expect((await one.next("turn_no")).reason).toBe("busy");
    });

    it("gets a new ticket when the first one has run out, and tries again when the bot server says no", async () => {
        await startGateway({ turnTimings: { ticketFreshMs: 0 } });
        bot.refusals.push(404);
        const who = await linked();
        await spoken(who);
        expect(bot.submitted[0]!.ticket).toBe("bdu_ticket-3");
    });

    it("says failed when the bot server cannot take the sound", async () => {
        bot.refusals.push(503, 503, 503);
        const who = await linked();
        who.send(turnMessage());
        await who.next("turn_go");
        sendSound(who);
        who.send({ t: "turn_end", turn: TURN });
        expect((await who.next("turn_no")).reason).toBe("failed");
    });

    it("hands the sound over again when the bot server was restarted", async () => {
        const who = await linked();
        await spoken(who);
        bot.forget();
        await until(() => bot.submitted.length === 2);
        finished();
        await answered(who);
    });

    it("says failed when no bot server is set, and leaves the link as it is", async () => {
        await startGateway({ botUrl: undefined });
        const who = await linked();
        who.send(turnMessage());
        expect((await who.next("turn_no")).reason).toBe("failed");
        await who.quiet();
    });

    it("never unlinks over a refused token: it asks the device to sign in again", async () => {
        const who = await linked();
        orbit.faults.set("turn", { status: 401, times: 1 });
        who.send(turnMessage());
        expect((await who.next("turn_no")).reason).toBe("busy");
        await who.next("challenge");
        expect(who.closeCode).toBeUndefined();
    });

    it("closes a connection that speaks before it is linked, or sends sound nobody asked for", async () => {
        const early = new TestDevice(url);
        devices.push(early);
        await early.hello("key-early");
        early.send(turnMessage());
        expect(await early.closed()).toBe(1008);
        const stray = await linked();
        stray.send(Buffer.alloc(10));
        expect(await stray.closed()).toBe(1008);
    });

    it.each([
        ["says the voice ran to its end", { whole: 1 }, "done?whole=1"],
        // A board from before 0.9.22: nothing it says makes a question heard
        ["says nothing of how it played", {}, "done"],
    ])("passes on what a board %s", async (_what, extra, told) => {
        const who = await linked();
        await spoken(who);
        expect(Number(bot.held[0])).toBeGreaterThanOrEqual(0);
        finished();
        await answered(who);
        who.send({ t: "turn_done", turn: TURN, ...extra });
        await until(() => bot.told.length > 0);
        expect(bot.told).toEqual([told]);
    });

    it("takes only the exact messages of a turn", () => {
        const read = (message: unknown) => readDeviceMessage(JSON.stringify(message));
        expect(read(turnMessage())).not.toBeNull();
        expect(read({ t: "turn_end", turn: TURN })).not.toBeNull();
        expect(read({ t: "turn_done", turn: TURN, whole: 1 })).not.toBeNull();
        for (const whole of [0, 2, true, "1", null]) expect(read({ t: "turn_done", turn: TURN, whole })).toBeNull();
        expect(read({ t: "turn_done", turn: TURN, more: 1 })).toBeNull();
        expect(read({ t: "turn_stop", turn: TURN, whole: 1 })).toBeNull();
        for (const bad of [
            turnMessage({ turn: "dev:short" }),
            turnMessage({ bytes: "10" }),
            turnMessage({ bytes: 0 }),
            turnMessage({ seconds: 1.5 }),
            turnMessage({ sha256: "nothex" }),
            turnMessage({ seat: "" }),
            turnMessage({ extra: "x" }),
            { t: "turn_end", turn: 1 },
            { t: "turn_done" },
        ])
            expect(read(bad)).toBeNull();
    });

    it("takes the bot server's address from BOT_SERVER_URL", () => {
        const env = { ADMIN_API_URL: "https://orbit.test", BRICK_DEVICE_GATEWAY_TOKEN: "t" };
        expect(optionsFromEnv(env).botUrl).toBeUndefined();
        expect(optionsFromEnv({ ...env, BOT_SERVER_URL: "https://bots.test/" }).botUrl).toBe("https://bots.test");
        expect(startupProblem(optionsFromEnv({ ...env, BOT_SERVER_URL: "bots.test" }))).toContain("BOT_SERVER_URL");
    });
});

describe("a turn that asks before something is made", () => {
    const ASK = { title: "A page about camels", place: "universe" };
    const question = { caption: "A page about camels. Shall I make it?", more: false, needsOk: true, ask: ASK };
    const ask = () => {
        bot.answerSound = MP3;
        bot.move({
            state: "done",
            over: undefined,
            answer: question,
            sound: { bytes: MP3.byteLength, sha256: sha(MP3) },
        });
    };
    async function asked(): Promise<TestDevice> {
        const who = await linked();
        await spoken(who);
        ask();
        expect(await who.next("answer")).toEqual({ t: "answer", turn: TURN, ...question });
        await who.next("sound");
        await who.next("sound_end");
        return who;
    }

    it("stays open after the question was played, and goes on to one more answer after a yes", async () => {
        const who = await asked();
        who.send({ t: "turn_done", turn: TURN, whole: 1 });
        who.send({ t: "turn_done", turn: TURN, whole: 1 });
        await until(() => bot.told.length > 0);
        await wait(50);
        // Heard, once
        expect(bot.told).toEqual(["done?whole=1"]);
        bot.move({ state: "working", answer: undefined, sound: undefined });
        who.send({ t: "turn_say", turn: TURN, say: "yes" });
        who.send({ t: "turn_say", turn: TURN, say: "yes" });
        expect(await who.next("turn_state")).toEqual({ t: "turn_state", turn: TURN, state: "working" });
        bot.move({ state: "done", answer: { caption: "Your page is ready.", more: false, made: "page" } });
        expect(await who.next("answer")).toEqual({
            t: "answer",
            turn: TURN,
            caption: "Your page is ready.",
            more: false,
            made: "page",
        });
        who.send({ t: "turn_done", turn: TURN });
        await until(() => bot.told.includes("done"));
        expect(bot.told).toEqual(["done?whole=1", "say?say=yes", "done"]);
    });

    it("takes the buttons off when it was answered in the chat, and says nothing more", async () => {
        const who = await asked();
        bot.move({ over: true });
        expect(await who.next("ask_over")).toEqual({ t: "ask_over", turn: TURN });
        who.send({ t: "turn_say", turn: TURN, say: "yes" });
        await who.quiet();
        expect(bot.told).not.toContain("say?say=yes");
    });

    it("passes a no and a later on once, and sends nothing after", async () => {
        for (const say of ["no", "later"] as const) {
            bot.told.length = 0;
            const who = await asked();
            who.send({ t: "turn_say", turn: TURN, say });
            who.send({ t: "turn_say", turn: TURN, say: "yes" });
            await until(() => bot.told.length > 0);
            bot.move({ over: true });
            await who.quiet();
            expect(bot.told).toEqual([`say?say=${say}`]);
            who.drop();
        }
    });

    it("drops the buttons when the bot server that asked was restarted", async () => {
        const who = await asked();
        bot.forget();
        expect(await who.next("ask_over")).toEqual({ t: "ask_over", turn: TURN });
        expect(bot.submitted.length).toBe(1);
    });

    it("says it failed, and sends no recording again, when the bot server was restarted after a yes", async () => {
        const who = await asked();
        bot.move({ state: "working", answer: undefined, sound: undefined });
        who.send({ t: "turn_say", turn: TURN, say: "yes" });
        expect(await who.next("turn_state")).toEqual({ t: "turn_state", turn: TURN, state: "working" });
        bot.forget();
        expect(await who.next("turn_no")).toMatchObject({ turn: TURN, reason: "failed" });
        expect(bot.submitted.length).toBe(1);
    });

    it("asks no question that was answered before the board saw it", async () => {
        const who = await linked();
        await spoken(who);
        bot.move({ state: "done", over: true, answer: question });
        expect(await who.next("answer")).toEqual({ t: "answer", turn: TURN, caption: question.caption, more: false });
    });

    it("says what waits for a tap in a few words", async () => {
        const who = await linked();
        await spoken(who);
        const answer = { caption: "That needs your tap.", more: false, needsOk: true, tap: `Delete ${"x".repeat(60)}` };
        bot.move({ state: "done", answer });
        expect(await who.next("answer")).toMatchObject({ needsOk: true, tap: `Delete ${"x".repeat(25)}` });
    });

    it("takes only the three answers to a question", () => {
        const read = (message: unknown) => readDeviceMessage(JSON.stringify(message));
        for (const say of ["yes", "no", "later"]) expect(read({ t: "turn_say", turn: TURN, say })).not.toBeNull();
        for (const say of ["maybe", "", 1, null]) expect(read({ t: "turn_say", turn: TURN, say })).toBeNull();
        expect(read({ t: "turn_say", turn: TURN })).toBeNull();
    });
});
