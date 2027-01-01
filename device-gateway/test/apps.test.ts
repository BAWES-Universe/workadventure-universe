// Small apps a Brick made: what a board that keeps them hears, and that no other board hears of them.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appText, cleanApps } from "../src/apps.ts";
import { readDeviceMessage } from "../src/messages.ts";
import { DeviceGateway } from "../src/server.ts";
import { FakeOrbit } from "./fakeOrbit.ts";
import { TestDevice } from "./testDevice.ts";

let orbit: FakeOrbit;
let gateway: DeviceGateway;
let url: string;
const devices: TestDevice[] = [];

beforeEach(async () => {
    orbit = new FakeOrbit();
    await start();
});

afterEach(async () => {
    for (const device of devices.splice(0)) device.drop();
    await gateway.close();
    await orbit.close();
});

const start = async (timings: Record<string, number> = {}) => {
    const orbitUrl = await orbit.listen();
    gateway = new DeviceGateway({
        port: 0,
        host: "127.0.0.1",
        orbitUrl,
        token: "gateway-token",
        trustedProxies: 0,
        orbitTimeoutMs: 500,
        write: () => undefined,
        timings: { secondMs: 40, linkedPollMs: 40, ...timings },
    });
    url = `ws://127.0.0.1:${await gateway.listen()}/v1`;
};

async function linked(): Promise<TestDevice> {
    const who = new TestDevice(url);
    devices.push(who);
    who.signIn(await who.hello());
    await who.next("linked");
    return who;
}

const LOOK = { colors: ["#1f9468", "#12805b", "#06402e"], pieces: ["die"] };
const app = (source: string, over: Record<string, unknown> = {}) => ({
    id: "app-1",
    revision: 1,
    name: "Dice",
    symbol: "die",
    seat: "seat-1",
    bytes: Buffer.byteLength(source),
    sha256: createHash("sha256").update(source).digest("hex"),
    engine: 2,
    uses: [] as string[],
    look: LOOK,
    before: false,
    cleared: 0,
    source,
    ...over,
});
const listed = ({ source: _, ...rest }: ReturnType<typeof app>) => rest;
const heard = (who: TestDevice, type: string) => who.heard.filter((message) => message.t === type);

describe("apps on a device", () => {
    it("says nothing of apps to a board that never asked about them", async () => {
        orbit.apps = [app("function draw() end")];
        const who = await linked();
        orbit.appsRev = 4;
        await who.quiet();
        expect(orbit.of("apps")).toEqual([]);
        who.send({ t: "app_get", id: "app-1", revision: 1 });
        expect(await who.closed()).toBe(1008);
    });

    it("sends the list once asked, and again only when it changes", async () => {
        const dice = app("function draw() end");
        orbit.apps = [dice];
        orbit.appsRev = 1;
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        expect(await who.next("apps")).toEqual({ t: "apps", rev: 1, part: 1, of: 1, apps: [listed(dice)] });
        expect(orbit.of("apps")[0]!.body).toMatchObject({ engine: 2 });
        await who.quiet();
        orbit.apps = [];
        orbit.appsRev = 2;
        expect(await who.next("apps")).toEqual({ t: "apps", rev: 2, part: 1, of: 1, apps: [] });
    });

    it("goes on sending the list after the board's sign-in is renewed", async () => {
        await gateway.close();
        await orbit.close();
        orbit = new FakeOrbit();
        await start({ renewBeforeMs: 60 * 60_000, askAgainMs: 60_000 });
        const who = await linked();
        const challenge = (await who.next("challenge")).challenge as string;
        who.send({ t: "apps_have", engine: 2 });
        await who.next("apps");
        who.signIn(challenge);
        await who.next("linked");
        // This gateway asks again at once, as every token here is due for renewal
        orbit.appsRev = 2;
        await who.next("challenge");
        expect(await who.next("apps")).toMatchObject({ rev: 2 });
    });

    it("sends an app's text in small frames between its first and last message", async () => {
        const source = `-- ${"x".repeat(9000)}`;
        orbit.apps = [app(source)];
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        await who.next("apps");
        who.send({ t: "app_get", id: "app-1", revision: 1 });
        expect(await who.next("app")).toMatchObject({ id: "app-1", revision: 1, bytes: source.length });
        await who.next("app_end");
        expect(who.sound.map((chunk) => chunk.byteLength)).toEqual([4096, 4096, source.length - 8192]);
        expect(Buffer.concat(who.sound).toString()).toBe(source);
    });

    it("sends the list again, and no text, when the app is gone or is not what Orbit named", async () => {
        orbit.apps = [app("function draw() end", { sha256: "0".repeat(64) })];
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        await who.next("apps");
        for (const revision of [1, 7]) {
            who.send({ t: "app_get", id: "app-1", revision });
            await who.next("apps");
        }
        expect(heard(who, "app")).toEqual([]);
        expect(who.sound).toEqual([]);
    });

    it("passes on that an app stopped, and that the old one was asked for", async () => {
        orbit.apps = [app("function draw() end")];
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        await who.next("apps");
        who.send({ t: "app_ended", id: "app-1", revision: 1, reason: "error", line: 0 });
        who.send({ t: "app_back", id: "app-1", revision: 1 });
        await who.next("apps");
        expect(orbit.of("app-ended")[0]!.body).toMatchObject({ id: "app-1", revision: 1, reason: "error", line: 0 });
        expect(orbit.of("app-back")[0]!.body).toMatchObject({ id: "app-1", revision: 1 });
    });

    const signedOut = async (signature: string) => {
        const who = new TestDevice(url);
        devices.push(who);
        const challenge = await who.hello();
        who.send({ t: "apps_wiped", challenge, signature });
        return { who, challenge };
    };

    it("says wiped to a signed-out board only when Orbit recorded it, then gives a new challenge", async () => {
        const { who, challenge } = await signedOut("signature");
        await who.next("wiped");
        expect((await who.next("challenge")).challenge).not.toBe(challenge);
        expect(orbit.of("apps-wiped")[0]!.body).toMatchObject({
            publicKey: "public-key-of-the-test-device",
            challenge,
            signature: "signature",
        });
    });

    for (const [what, signature] of [
        ["refused", "nonsense"],
        ["too late for its challenge", "stale"],
    ] as const) {
        it(`gives a board whose wipe was ${what} only a new challenge`, async () => {
            const { who, challenge } = await signedOut(signature);
            expect((await who.next("challenge")).challenge).not.toBe(challenge);
            await who.quiet();
            expect(heard(who, "wiped")).toEqual([]);
        });
    }

    const many = (count: number) =>
        Array.from({ length: count }, (_, at) =>
            app(`-- ${at}`, { id: `app-${at}`.padEnd(40, "x"), seat: "s".repeat(40), name: "\u0645".repeat(24) })
        );

    it("never cuts a long list: it comes in parts of one number", async () => {
        orbit.apps = many(24);
        orbit.appsRev = 3;
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        const parts = [await who.next("apps")];
        while (parts.length < (parts[0]!.of as number)) parts.push(await who.next("apps"));
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.map((part) => [part.rev, part.part, part.of])).toEqual(
            parts.map((_, at) => [3, at + 1, parts.length])
        );
        for (const part of parts) expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThanOrEqual(4096);
        expect(parts.flatMap((part) => part.apps as unknown[])).toEqual(orbit.apps.map(listed as never));
        await who.quiet();
    });

    it("takes one asking for each listed app at once, and counts any asking after that", async () => {
        orbit.apps = many(24);
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        const first = await who.next("apps");
        for (let part = 1; part < (first.of as number); part++) await who.next("apps");
        for (const one of orbit.apps) who.send({ t: "app_get", id: one.id, revision: 1 });
        for (let at = 0; at < 24; at++) {
            await who.next("app");
            await who.next("app_end");
        }
        for (let at = 0; at < 31; at++) who.send({ t: "app_get", id: orbit.apps[0]!.id, revision: 1 });
        expect(await who.closed()).toBe(1008);
    });

    it("sends no list when an entry is not whole, and asks again at the next look", async () => {
        const dice = app("function draw() end");
        orbit.apps = [dice, app("two", { id: "app-2", symbol: "<b>" })];
        orbit.appsRev = 1;
        const who = await linked();
        who.send({ t: "apps_have", engine: 2 });
        await who.quiet();
        expect(orbit.of("apps").length).toBeGreaterThan(1);
        orbit.apps = [dice];
        expect(await who.next("apps")).toMatchObject({ rev: 1, apps: [listed(dice)] });
    });

    it("takes only whole messages about apps", () => {
        const read = (message: unknown) => readDeviceMessage(JSON.stringify(message));
        const ended = { t: "app_ended", id: "app-1", revision: 1, reason: "too_slow", line: 12 };
        expect(read(ended)).not.toBeNull();
        for (const over of [{ reason: "it said hello" }, { line: -1 }, { line: "12" }, { revision: 0 }, { id: "" }])
            expect(read({ ...ended, ...over })).toBeNull();
        for (const engine of [0, 1.5, "2"]) expect(read({ t: "apps_have", engine })).toBeNull();
    });

    it("holds what Orbit lists and sends to its shape", () => {
        const whole = listed(app("one"));
        expect(cleanApps([whole])).toEqual([whole]);
        for (const broken of [{ ...whole, sha256: "x" }, { ...whole, symbol: "<b>" }, { ...whole, cleared: -1 }, null])
            expect(cleanApps([whole, broken])).toBeNull();
        expect(cleanApps(undefined)).toBeNull();
        expect(cleanApps([{ ...whole, name: "Di\u202ece", uses: ["mic", "net"] }])).toMatchObject([
            { name: "Dice", uses: ["mic"] },
        ]);
        const big = "x".repeat(32 * 1024 + 1);
        expect(appText(big, createHash("sha256").update(big).digest("hex"))).toBeNull();
    });
});
