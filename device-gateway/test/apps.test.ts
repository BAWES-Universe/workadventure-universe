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
    const orbitUrl = await orbit.listen();
    gateway = new DeviceGateway({
        port: 0,
        host: "127.0.0.1",
        orbitUrl,
        token: "gateway-token",
        trustedProxies: 0,
        orbitTimeoutMs: 500,
        write: () => undefined,
        timings: { secondMs: 40, linkedPollMs: 40 },
    });
    url = `ws://127.0.0.1:${await gateway.listen()}/v1`;
});

afterEach(async () => {
    for (const device of devices.splice(0)) device.drop();
    await gateway.close();
    await orbit.close();
});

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
        expect(await who.next("apps")).toEqual({ t: "apps", rev: 1, apps: [listed(dice)] });
        expect(orbit.of("apps")[0]!.body).toMatchObject({ engine: 2 });
        await who.quiet();
        orbit.apps = [];
        orbit.appsRev = 2;
        expect(await who.next("apps")).toEqual({ t: "apps", rev: 2, apps: [] });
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

    it("passes on a signed-out board's word that it erased, and gives it a new challenge", async () => {
        const who = new TestDevice(url);
        devices.push(who);
        const challenge = await who.hello();
        who.send({ t: "apps_wiped", challenge, signature: "signature" });
        expect((await who.next("challenge")).challenge).not.toBe(challenge);
        expect(orbit.of("apps-wiped")[0]!.body).toMatchObject({
            publicKey: "public-key-of-the-test-device",
            challenge,
            signature: "signature",
        });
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
        expect(cleanApps([whole, { ...whole, sha256: "x" }, { ...whole, symbol: "<b>" }, null])).toEqual([whole]);
        expect(cleanApps([{ ...whole, name: "Di\u202ece", uses: ["mic", "net"] }])).toMatchObject([
            { name: "Dice", uses: ["mic"] },
        ]);
        const big = "x".repeat(32 * 1024 + 1);
        expect(appText(big, createHash("sha256").update(big).digest("hex"))).toBeNull();
    });
});
