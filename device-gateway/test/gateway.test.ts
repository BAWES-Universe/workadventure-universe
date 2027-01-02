import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { optionsFromEnv, startupProblem, startupWarning } from "../src/config.ts";
import { cleanName, frame, readDeviceMessage } from "../src/messages.ts";
import { addressOf, DeviceGateway, type GatewayOptions } from "../src/server.ts";
import { FakeOrbit } from "./fakeOrbit.ts";
import { SEALED_KEY, TestDevice } from "./testDevice.ts";

let orbit: FakeOrbit;
let gateway: DeviceGateway;
let url: string;
const devices: TestDevice[] = [];
const written: string[] = [];

async function startGateway(over: Partial<GatewayOptions> = {}): Promise<void> {
    await gateway?.close();
    gateway = new DeviceGateway({
        port: 0,
        host: "127.0.0.1",
        orbitUrl: await orbitUrl,
        token: "gateway-token",
        trustedProxies: 0,
        orbitTimeoutMs: 200,
        write: (line) => written.push(line),
        ...over,
        // A second of Orbit's lasts 40 ms, and a linked device is asked about as often
        timings: { secondMs: 40, linkedPollMs: 40, ...over.timings },
    });
    url = `ws://127.0.0.1:${await gateway.listen()}/v1`;
}

let orbitUrl: Promise<string>;

beforeEach(async () => {
    orbit = new FakeOrbit();
    orbitUrl = orbit.listen();
    await startGateway();
});

afterEach(async () => {
    for (const device of devices.splice(0)) device.drop();
    await gateway.close();
    await orbit.close();
});

function device(options?: ConstructorParameters<typeof TestDevice>[1]): TestDevice {
    const made = new TestDevice(url, options);
    devices.push(made);
    return made;
}

/** A device that has signed in, with a link Orbit knows. */
async function linked(publicKey?: string): Promise<TestDevice> {
    const who = device();
    who.signIn(await who.hello(publicKey));
    await who.next("linked");
    return who;
}

async function pairing(): Promise<TestDevice> {
    const who = device();
    who.start(await who.hello());
    await who.next("pairing");
    return who;
}

describe("the whole path", () => {
    it("pairs, links, follows the Bricks, signs in again when a token is refused, and unlinks", async () => {
        const who = device();
        who.start(await who.hello());
        expect(await who.next("pairing")).toMatchObject({
            deviceCode: "secret-device-code",
            code: "123456",
            link: "https://play.example.test/#device=secret-link",
        });
        await who.quiet();
        orbit.pairing = "confirm";
        expect(await who.next("confirm")).toEqual({
            t: "confirm",
            owner: "Amal",
            bricks: [{ name: "Pip", look: "brick-orange" }],
            approval: "approval-1",
        });
        // Said once, and again only for a new pick
        await who.quiet();
        orbit.approval = "approval-2";
        await who.next("confirm");
        who.answer("link", "approval-2");
        const first = await who.next("linked");
        expect(first).toEqual({
            t: "linked",
            name: "Pocket Brick",
            seats: [{ seat: "seat-1", name: "Pip", look: "brick-orange" }],
        });
        expect(JSON.stringify(who.heard)).not.toContain("bdt_");
        await who.quiet();

        orbit.seats = [...orbit.seats, { seat: "seat-2", name: "Dot", look: null }];
        expect((await who.next("bricks")).seats).toHaveLength(2);

        // A Brick taken off raises the link number: the old token is refused, the link is not over
        orbit.seats = orbit.seats.slice(1);
        orbit.linkNumber = 2;
        const again = (await who.next("challenge")).challenge as string;
        await who.quiet();
        who.signIn(again);
        expect(await who.next("linked")).toMatchObject({
            seats: [{ seat: "seat-2", name: "Dot" }],
        });

        orbit.linkEnded = true;
        who.signIn((await who.next("challenge")).challenge as string);
        await who.next("unlinked");
        expect(await who.closed()).toBe(1000);

        for (const call of orbit.calls) expect(call.authorization).toBe("Bearer gateway-token");
        expect(orbit.of("start")[0]!.body).toMatchObject({
            publicKey: "public-key-of-the-test-device",
            address: "127.0.0.1",
        });
    });

    it("No on the device ends the pairing and links nothing", async () => {
        const who = await pairing();
        orbit.pairing = "confirm";
        await who.next("confirm");
        who.answer("refuse");
        await who.next("ended");
        await who.quiet();
        expect(who.closeCode).toBeUndefined();
    });

    it("a pairing that runs out is ended", async () => {
        const who = await pairing();
        orbit.pairing = "ended";
        await who.next("ended");
    });

    it("asks a linked device to sign in before its token is over", async () => {
        await startGateway({ timings: { renewBeforeMs: 60 * 60_000 } });
        const who = await linked();
        const challenge = (await who.next("challenge")).challenge as string;
        await who.quiet();
        who.signIn(challenge);
        await who.next("linked");
    });
});

describe("a sign-in the gateway asks for", () => {
    it("asks again soon when no challenge could be had", async () => {
        await startGateway({ timings: { renewBeforeMs: 60 * 60_000 } });
        const who = device();
        const first = await who.hello();
        orbit.faults.set("challenge", { status: 500, times: 1 });
        who.signIn(first);
        await who.next("linked");
        await who.next("challenge");
        expect(orbit.of("challenge")).toHaveLength(3);
    });
});

describe("lost answers and drops", () => {
    it("takes a pairing up again after a drop", async () => {
        const first = await pairing();
        first.drop();
        orbit.pairing = "confirm";
        const who = device();
        await who.hello();
        who.send({ t: "again", deviceCode: "secret-device-code" });
        expect(await who.next("pairing_state")).toEqual({
            t: "pairing_state",
            state: "confirm",
        });
        await who.next("confirm");
        who.answer();
        await who.next("linked");
    });

    it("after again, a pairing that was linked gets a fresh challenge to sign in with", async () => {
        orbit.pairing = "linked";
        const who = device();
        const first = await who.hello();
        who.send({ t: "again", deviceCode: "secret-device-code" });
        expect(await who.next("pairing_state")).toMatchObject({ state: "linked" });
        const fresh = (await who.next("challenge")).challenge as string;
        expect(fresh).not.toBe(first);
        who.signIn(fresh);
        await who.next("linked");
    });

    it("a press whose answer Orbit lost is found again and never refused", async () => {
        const who = await pairing();
        orbit.pairing = "confirm";
        await who.next("confirm");
        orbit.faults.set("confirm", { status: 500, after: true, times: 1 });
        who.answer();
        await who.next("busy");
        expect(await who.next("pairing_state")).toMatchObject({ state: "linked" });
        who.signIn((await who.next("challenge")).challenge as string);
        await who.next("linked");
    });

    it("asks again when the pick changed while the press was on its way, and takes the second press", async () => {
        // A second of Orbit's is long here, so no poll gets between the change and the press
        await startGateway({ timings: { secondMs: 1000 } as GatewayOptions["timings"] });
        const who = await pairing();
        orbit.pairing = "confirm";
        expect(await who.next("confirm", 8000)).toMatchObject({ approval: "approval-1" });

        orbit.approval = "approval-2";
        who.answer("link", "approval-1");
        expect(await who.next("confirm")).toMatchObject({ approval: "approval-2" });
        who.answer("link", "approval-2");
        await who.next("linked");
    });

    it("stays with a link whose pick is being made again, and asks when it is made", async () => {
        const who = await pairing();
        orbit.pairing = "confirm";
        await who.next("confirm");
        orbit.pairing = "show_code";
        who.answer();
        expect(await who.next("pairing_state")).toEqual({ t: "pairing_state", state: "show_code" });
        orbit.pairing = "confirm";
        await who.next("confirm");
        who.answer();
        await who.next("linked");
    });

    it("keeps trying for the challenge a lost answer leaves owed", async () => {
        const who = await pairing();
        orbit.pairing = "confirm";
        await who.next("confirm");
        orbit.faults.set("challenge", { status: 500, times: 2 });
        orbit.pairing = "linked";
        expect(await who.next("pairing_state")).toMatchObject({ state: "linked" });
        // Nothing is asked and nothing is said of the trouble; the challenge comes once Orbit answers
        who.signIn((await who.next("challenge")).challenge as string);
        await who.next("linked");
        expect(orbit.of("challenge")).toHaveLength(4);
        await who.quiet(800);
        expect(orbit.of("challenge")).toHaveLength(4);
    });

    it("a press sent again after it was taken is answered with the state", async () => {
        orbit.pairing = "linked";
        const who = device();
        await who.hello();
        who.answer();
        expect(await who.next("pairing_state")).toMatchObject({ state: "linked" });
        await who.next("challenge");
    });
});

describe("when Orbit can not answer", () => {
    const faults = [
        ["slow", { hang: true }, 15],
        ["429", { status: 429 }, 60],
        ["500", { status: 500 }, 15],
        ["a 400", { status: 400 }, 15],
        ["a wrong gateway token", { status: 403 }, 15],
        ["a 401 that is not Orbit’s refusal", { status: 401, error: "Unauthorized" }, 15],
    ] as const;

    for (const [what, fault, retryIn] of faults) {
        it(`says busy and forgets nothing: ${what}`, async () => {
            const who = device();
            const challenge = await who.hello();
            orbit.faults.set("signin", { ...fault });
            who.signIn(challenge);
            expect(await who.next("busy")).toEqual({ t: "busy", retryIn });
            orbit.faults.clear();
            who.signIn(challenge);
            await who.next("linked");
        });
    }

    it("says busy when Orbit is away", async () => {
        await orbit.close();
        const who = device();
        await who.opened;
        who.send({ t: "hello", v: 1, publicKey: "public-key" });
        expect(await who.next("busy")).toEqual({ t: "busy", retryIn: 15 });
        expect(who.closeCode).toBeUndefined();
    });

    it("takes hello again after busy", async () => {
        orbit.faults.set("challenge", { status: 500, times: 1 });
        const who = device();
        await who.opened;
        who.send({ t: "hello", v: 1, publicKey: "public-key" });
        await who.next("busy");
        await who.hello("public-key");
    });

    it("sends a linked device nothing while Orbit is in trouble", async () => {
        const who = await linked();
        for (const status of [500, 429, 403]) {
            orbit.faults.set("device", { status });
            await who.quiet();
        }
        orbit.faults.set("device", { hang: true });
        await who.quiet(500);
        orbit.faults.clear();
        orbit.name = "Desk";
        expect(await who.next("bricks")).toMatchObject({ name: "Desk" });
    });

    it("answers a stale challenge with a new one, three times, then busy", async () => {
        const who = device();
        let challenge = await who.hello();
        orbit.faults.set("signin", { status: 409 });
        for (let i = 0; i < 3; i++) {
            who.signIn(challenge);
            challenge = (await who.next("challenge")).challenge as string;
        }
        who.signIn(challenge);
        await who.next("busy");
    });

    it("keeps the link for old firmware", async () => {
        const who = device();
        const challenge = await who.hello();
        orbit.faults.set("signin", { status: 426 });
        who.signIn(challenge);
        expect(await who.next("update")).toEqual({ t: "update" });
        expect(who.closeCode).toBeUndefined();
    });

    it("refuses only on Orbit’s refusal, and closes", async () => {
        const who = device();
        const challenge = await who.hello();
        orbit.linkEnded = true;
        who.signIn(challenge);
        await who.next("refused");
        expect(await who.closed()).toBe(1000);
    });
});

describe("an answer that comes late", () => {
    /** `who` asks to sign in; Orbit does it, and answers only after a while. */
    async function signingInSlowly(): Promise<TestDevice> {
        await startGateway({ orbitTimeoutMs: 2000 });
        const who = device();
        const challenge = await who.hello();
        orbit.faults.set("signin", { delayMs: 300, times: 1 });
        who.signIn(challenge);
        while (orbit.of("signin").length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
        return who;
    }

    it("does nothing for a connection that has dropped, and leaves the one made after it alone", async () => {
        const old = await signingInSlowly();
        old.drop();
        const fresh = await linked();
        await new Promise((resolve) => setTimeout(resolve, 500));
        await fresh.quiet();
        expect(fresh.closeCode).toBeUndefined();
        // Still the one that holds the device: the next sign-in closes it
        await linked();
        expect(await fresh.closed()).toBe(4000);
    });

    it("never takes a device back from a newer connection", async () => {
        const old = await signingInSlowly();
        const fresh = await linked();
        expect(await old.closed()).toBe(4000);
        expect(old.heard.map((message) => message.t)).toEqual(["challenge"]);
        await fresh.quiet();
        expect(fresh.closeCode).toBeUndefined();
    });
});

describe("an answer from Orbit that is too long", () => {
    it("is given up on as soon as it passes the limit, not after it has all arrived", async () => {
        await startGateway({ orbitTimeoutMs: 5000 });
        orbit.faults.set("challenge", { flood: true, times: 1 });
        const who = device();
        await who.opened;
        who.send({ t: "hello", v: 1, publicKey: "public-key-of-the-test-device" });
        await who.next("busy", 2000);
        const until = Date.now() + 2000;
        while (orbit.flooding > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
        expect(orbit.flooding).toBe(0);
    });
});

describe("connections and limits", () => {
    it("keeps one connection per device: the newer sign-in closes the older", async () => {
        const first = await linked("the-same-device-key");
        const other = await linked("another-device-key");
        const second = await linked("the-same-device-key");
        expect(await first.closed()).toBe(4000);
        expect(second.closeCode).toBeUndefined();
        expect(other.closeCode).toBeUndefined();
    });

    it("closes on anything that is not a message it knows, without telling the device to forget", async () => {
        const hello = { t: "hello", v: 1, publicKey: "public-key" };
        const bad: unknown[] = [
            "not json",
            "[1]",
            { t: "dance" },
            { ...hello, extra: "field" },
            { ...hello, v: 2 },
            { ...hello, publicKey: "x".repeat(601) },
            { t: "again", deviceCode: "before hello" },
            Buffer.from(JSON.stringify(hello)),
        ];
        for (const message of bad) {
            const who = device();
            await who.opened;
            who.send(message);
            expect(await who.closed()).toBe(1008);
            expect(who.heard).toEqual([]);
        }
        expect(orbit.calls).toEqual([]);
    });

    it("closes on the wrong order", async () => {
        const who = await linked();
        who.start("challenge");
        expect(await who.closed()).toBe(1008);
        const twice = device();
        await twice.hello();
        twice.send({
            t: "hello",
            v: 1,
            publicKey: "public-key-of-the-test-device",
        });
        expect(await twice.closed()).toBe(1008);
    });

    it("closes a frame over 4 KB", async () => {
        const who = device();
        await who.opened;
        who.send("x".repeat(4097));
        expect(await who.closed()).toBe(1009);
    });

    it("closes a device that sends too much", async () => {
        const who = device();
        await who.hello();
        for (let i = 0; i < 40; i++) who.send({ t: "again", deviceCode: "code" });
        expect(await who.closed()).toBe(1008);
    });

    it("limits connections not yet linked, per address and in all", async () => {
        await startGateway({
            maxUnlinkedPerAddress: 2,
            maxUnlinked: 3,
            trustedProxies: 1,
        });
        const from = (address: string) => ({
            headers: { "x-forwarded-for": address },
        });
        const first = device(from("203.0.113.1"));
        const challenge = await first.hello("first");
        await device(from("203.0.113.1")).opened;
        await expect(device(from("203.0.113.1")).opened).rejects.toThrow("429");
        await device(from("203.0.113.2")).opened;
        await expect(device(from("203.0.113.3")).opened).rejects.toThrow("429");
        // A linked device no longer counts
        first.signIn(challenge);
        await first.next("linked");
        await device(from("203.0.113.1")).opened;
    });

    it("gives a device 15 seconds for its first message, and not for ever to sign in", async () => {
        await startGateway({ timings: { firstMessageMs: 60, signInMs: 200 } });
        const silent = device();
        await silent.opened;
        expect(await silent.closed()).toBe(1008);
        const idle = device();
        await idle.hello();
        expect(await idle.closed()).toBe(1008);
    });

    it("closes a device that misses two pings", async () => {
        await startGateway({ pingMs: 40 });
        const deaf = device({ autoPong: false });
        const hearing = device();
        await Promise.all([deaf.opened, hearing.opened]);
        expect(await deaf.closed()).toBe(1006);
        await hearing.quiet();
        expect(hearing.closeCode).toBeUndefined();
    });

    it("answers /health and nothing else over http", async () => {
        const base = url.replace("ws:", "http:").replace("/v1", "");
        await linked();
        expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true });
        expect((await fetch(`${base}/stats`)).status).toBe(404);
    });
});

describe("what goes out and what is written down", () => {
    it("keeps an answer within 4 KB by shortening what is only read", () => {
        const answer = (letter: string) => ({
            t: "answer",
            turn: "dev:AAAAAAAAAAAAAAAAAAAAAA",
            caption: letter.repeat(200),
            more: false,
            words: letter.repeat(600),
            rest: `${letter.repeat(9)} `.repeat(60).trim(),
            lang: "ar",
        });
        // All three full in Arabic fit as they are
        expect(frame(answer("م"))).toBe(JSON.stringify(answer("م")));
        // Wider letters don't: only `rest` gives way, and the board is told there is more
        const sent = answer("語");
        const text = frame(sent);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
        const read = JSON.parse(text) as typeof sent;
        expect(read).toMatchObject({ caption: sent.caption, words: sent.words, more: true });
        expect(read.rest.endsWith("語…")).toBe(true);
        expect(sent.rest.startsWith(read.rest.slice(0, -1))).toBe(true);
    });

    it("cleans names and keeps a frame within 4 KB", async () => {
        expect(cleanName("  Pi\u202Ep\u0007\n‏  ")).toBe("Pip");
        expect(cleanName("🧱".repeat(50))).toBe("🧱".repeat(40));
        expect(cleanName("a\ud800b")).toBe("ab");
        const seats = Array.from({ length: 50 }, (_, i) => ({
            seat: `seat-${i}`.padEnd(43, "x"),
            name: "ع".repeat(40),
            look: "brick-orange",
        }));
        const text = frame({ t: "linked", name: "Desk", seats });
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
        expect((JSON.parse(text) as { seats: unknown[] }).seats.length).toBeGreaterThanOrEqual(12);

        const who = device();
        orbit.name = "De\u2066sk";
        orbit.seats = [{ seat: "seat-1", name: "P".repeat(80), look: "brick-orange" }];
        who.signIn(await who.hello());
        expect(await who.next("linked")).toMatchObject({
            name: "Desk",
            seats: [{ name: "P".repeat(40) }],
        });
    });

    it("writes event kinds and counts only", async () => {
        await linked();
        gateway.counts.report((line) => written.push(line));
        const all = written.join("\n");
        expect(all).toContain("signed_in=1");
        for (const secret of [
            "secret",
            "bdt_",
            "public-key",
            "challenge-",
            "Pip",
            "Pocket",
            "gateway-token",
            "127.0.0.1",
            "123456",
        ])
            expect(all).not.toContain(secret);
    });

    it("does not start without its token or Orbit’s address", () => {
        expect(startupProblem(optionsFromEnv({ ADMIN_API_URL: "http://orbit" }))).toContain(
            "BRICK_DEVICE_GATEWAY_TOKEN"
        );
        expect(startupProblem(optionsFromEnv({ BRICK_DEVICE_GATEWAY_TOKEN: "t" }))).toContain("ADMIN_API_URL");
        expect(
            startupProblem(
                optionsFromEnv({
                    BRICK_DEVICE_GATEWAY_TOKEN: "t",
                    ADMIN_API_URL: "http://orbit/",
                })
            )
        ).toBeNull();
    });

    it("takes an http address only on its own machine or network", () => {
        const problem = (url: string) =>
            startupProblem(optionsFromEnv({ BRICK_DEVICE_GATEWAY_TOKEN: "t", ADMIN_API_URL: url }));
        for (const url of [
            "http://orbit.example.test",
            "http://Orbit.Example.Test.:3000",
            "http://203.0.113.9",
            "http://user@198.51.100.7:8",
            "http://172.32.0.1",
            "http://[2001:db8::1]:3000",
        ])
            expect(problem(url)).toContain("Use https");
        for (const url of [
            "https://orbit.example.test",
            "http://orbit:3000",
            "http://localhost:3000",
            "http://app.localhost",
            "http://127.0.0.1",
            "http://10.0.0.4",
            "http://172.20.0.2",
            "http://192.168.1.5",
            "http://100.101.1.2",
            "http://[::1]:8",
            "http://[fd00::2]",
            "http://host.docker.internal:3000",
            "http://orbit.local",
        ])
            expect(problem(url)).toBeNull();
    });

    it("starts on plain http to another machine, and says so", () => {
        const warning = (url: string) =>
            startupWarning(optionsFromEnv({ BRICK_DEVICE_GATEWAY_TOKEN: "t", ADMIN_API_URL: url }));
        for (const url of ["http://orbit:3000", "HTTP://10.0.0.4", "http://orbit.internal"])
            expect(warning(url)).toContain("plain http");
        for (const url of ["https://orbit.example.test", "http://localhost:3000", "http://127.0.0.1", "http://[::1]:8"])
            expect(warning(url)).toBeNull();
    });

    it("takes the address from the proxy header only behind a trusted proxy", () => {
        expect(addressOf("198.51.100.7, 203.0.113.9", "::ffff:10.0.0.1", 0)).toBe("10.0.0.1");
        expect(addressOf("198.51.100.7, 203.0.113.9", "10.0.0.1", 1)).toBe("203.0.113.9");
        expect(addressOf("198.51.100.7, 203.0.113.9", "10.0.0.1", 2)).toBe("198.51.100.7");
        expect(addressOf(undefined, "10.0.0.1", 1)).toBe("10.0.0.1");
    });

    it("counts an IPv6 address by its /64, straight or behind a proxy", () => {
        const home = "2001:db8:12:3400::/64";
        expect(addressOf(undefined, "2001:db8:12:3400::1", 0)).toBe(home);
        expect(addressOf(undefined, "2001:0DB8:0012:3400:ffff:ffff:ffff:ffff", 0)).toBe(home);
        expect(addressOf("2001:db8:12:3400:abcd::7", "10.0.0.1", 1)).toBe(home);
        expect(addressOf(undefined, "2001:db8:12:3401::1", 0)).toBe("2001:db8:12:3401::/64");
        expect(addressOf(undefined, "fe80::1%eth0", 0)).toBe("fe80:0:0:0::/64");
        expect(addressOf(undefined, "64:ff9b::192.0.2.1", 0)).toBe("64:ff9b:0:0::/64");
        expect(addressOf(undefined, "::ffff:192.0.2.1", 0)).toBe("192.0.2.1");
        expect(addressOf("not an address", "10.0.0.1", 1)).toBe("not an address");
    });

    it("fifty addresses of one home are one address", async () => {
        await startGateway({ maxUnlinkedPerAddress: 3, trustedProxies: 1 });
        const from = (address: string) => ({ headers: { "x-forwarded-for": address } });
        const made = Array.from({ length: 50 }, (_, i) => device(from(`2001:db8:12:3400::${(i + 1).toString(16)}`)));
        const opened = await Promise.allSettled(made.map((who) => who.opened));
        expect(opened.filter((result) => result.status === "fulfilled")).toHaveLength(3);
        // Another home still gets in
        await device(from("2001:db8:99:1::1")).opened;
    });

    it("says how many of 50 long names were left out, on the question, on linked and on bricks", async () => {
        const many = (name: string) =>
            Array.from({ length: 50 }, (_, i) => ({
                seat: `seat-${i}`.padEnd(43, "x"),
                name: `${i} ${name.repeat(40)}`,
                look: "brick-orange",
            }));
        const whole = (message: Record<string, unknown>, key: "bricks" | "seats") => {
            const shown = (message[key] as unknown[]).length;
            expect(shown).toBeGreaterThan(0);
            expect(shown).toBeLessThan(50);
            expect(shown + (message.more as number)).toBe(50);
            expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThanOrEqual(4096);
        };
        orbit.seats = many("ع");
        const who = await pairing();
        orbit.pairing = "confirm";
        whole(await who.next("confirm"), "bricks");
        who.answer();
        whole(await who.next("linked"), "seats");
        orbit.seats = many("ب");
        whole(await who.next("bricks"), "seats");
        // All of them fit: nothing to say
        orbit.seats = many("ع").slice(0, 2);
        expect(await who.next("bricks")).not.toHaveProperty("more");
    });

    it("reads exactly the messages of the brief", () => {
        expect(readDeviceMessage(JSON.stringify({ t: "again", deviceCode: "x" }))).not.toBeNull();
        expect(readDeviceMessage(JSON.stringify({ t: "__proto__" }))).toBeNull();
        expect(readDeviceMessage(JSON.stringify({ t: "constructor" }))).toBeNull();
    });
});

describe("a sealed device", () => {
    /** Signed in, with the empty next secret such a device sends. */
    async function linkedSealed(): Promise<TestDevice> {
        const who = device();
        who.signIn(await who.hello(SEALED_KEY), "");
        await who.next("linked");
        return who;
    }

    it("takes its long key and signature, and nothing else as long", () => {
        const long = "k".repeat(563);
        const read = (message: Record<string, unknown>) => readDeviceMessage(JSON.stringify(message));
        expect(read({ t: "hello", v: 1, publicKey: long })).not.toBeNull();
        expect(read({ t: "bye", challenge: "c", link: "d".repeat(64), signature: "s".repeat(512) })).not.toBeNull();
        expect(read({ t: "hello", v: 1, publicKey: "k".repeat(601) })).toBeNull();
        expect(read({ t: "bye", challenge: long, link: "d", signature: "s" })).toBeNull();
        expect(read({ t: "bye", challenge: "c", link: long, signature: "s" })).toBeNull();
        expect(read({ t: "again", deviceCode: long })).toBeNull();
    });

    it("is told its link is over, only for Orbit's own word", async () => {
        orbit.linkEnded = true;
        const who = device();
        who.signIn(await who.hello(SEALED_KEY), "");
        expect(await who.next("over")).toEqual({ t: "over" });
        expect(await who.closed()).toBe(1000);
        expect(orbit.of("signin")[0]!.body).toMatchObject({ publicKey: SEALED_KEY, nextDigest: "" });
    });

    it.each([
        ["a 410 with no word of Orbit's", { status: 410, error: "Gone" }, "busy"],
        ["a refusal", { status: 401 }, "refused"],
        ["Orbit with no server name", { status: 503 }, "busy"],
    ])("keeps its link through %s", async (_name, fault, told) => {
        const who = device();
        const challenge = await who.hello(SEALED_KEY);
        orbit.faults.set("signin", fault);
        who.signIn(challenge, "");
        await who.next(told);
        await who.quiet();
    });

    it("is never told it was unlinked: a linked one that is refused hears refused, and one that is over hears over", async () => {
        for (const [fault, told] of [
            [{ status: 401 }, "refused"],
            [{ status: 410, error: "Over" }, "over"],
        ] as const) {
            const who = await linkedSealed();
            // Its token is refused, so it is asked to sign in again
            orbit.linkNumber++;
            const challenge = (await who.next("challenge")).challenge as string;
            orbit.faults.set("signin", { ...fault, times: 1 });
            who.signIn(challenge, "");
            await who.next(told);
            expect(await who.closed()).toBe(1000);
        }
    });

    it("says bye before anything else, and is answered and closed", async () => {
        const who = device();
        who.bye(await who.hello(SEALED_KEY));
        expect(await who.next("bye_ok")).toEqual({ t: "bye_ok" });
        expect(await who.closed()).toBe(1000);
        expect(orbit.of("bye").map((call) => call.body)).toEqual([
            {
                publicKey: SEALED_KEY,
                challenge: "challenge-1",
                link: "c".repeat(64),
                signature: "s".repeat(512),
                address: "127.0.0.1",
            },
        ]);
    });

    it("says bye again after trouble, and gets no bye_ok for one Orbit did not take", async () => {
        const who = device();
        const challenge = await who.hello(SEALED_KEY);
        orbit.faults.set("bye", { status: 500, times: 1 });
        who.bye(challenge);
        await who.next("busy");
        who.bye(challenge);
        await who.next("bye_ok");
    });

    it("may not say bye while linked or pairing", async () => {
        const who = await linkedSealed();
        who.bye("challenge-1");
        expect(await who.closed()).toBe(1008);
        const other = device();
        other.start(await other.hello(SEALED_KEY), "PS256");
        await other.next("pairing");
        other.bye("challenge-1");
        expect(await other.closed()).toBe(1008);
        expect(orbit.of("bye")).toEqual([]);
    });
});
