import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { brickHelloSender, pendingBrickHello, startBrickHello, type BrickHelloStatus } from "../BrickFirstOpen";

describe("the first real Brick message", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("shares the opening between pending handover, a direct link and a first send while the bot joins", async () => {
        const room = {};
        const order: string[] = [];
        const save = vi.fn((): Promise<BrickHelloStatus> => {
            if (order.length === 0) {
                order.push("joining");
                return Promise.resolve("wait");
            }
            order.push("hello");
            return Promise.resolve("saved");
        });
        const opening = startBrickHello(room, "@me:chat", "brick", save);
        expect(startBrickHello(room, "@me:chat", "brick", save)).toBe(opening);
        expect(pendingBrickHello(room)).toBe(opening);
        const first = pendingBrickHello(room)?.then(() => order.push("my first message"));
        expect(pendingBrickHello({})).toBeUndefined();
        await vi.runAllTimersAsync();
        await first;
        expect(order).toEqual(["joining", "hello", "my first message"]);
        expect(pendingBrickHello(room)).toBeUndefined();
        await startBrickHello(room, "@me:chat", "brick", save);
        expect(save).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("remembers an existing history only for that room, account and Brick", async () => {
        const save = vi.fn(() => Promise.resolve("existing" as const));
        const room = {};
        await startBrickHello(room, "@me:chat", "brick", save);
        await startBrickHello(room, "@me:chat", "brick", save);
        await startBrickHello(room, "@you:chat", "brick", save);
        await startBrickHello(room, "@you:chat", "other", save);
        await startBrickHello({}, "@you:chat", "other", save);
        expect(save).toHaveBeenCalledTimes(4);
    });

    it("bounds a hung sign-in and aborts the request before releasing the composer", async () => {
        const room = {};
        const save = vi.fn(
            (_signal: AbortSignal) =>
                new Promise<BrickHelloStatus>(() => {
                    // never settles: a hung sign-in
                })
        );
        const ready = startBrickHello(room, "@me:chat", "brick", save);
        await vi.advanceTimersByTimeAsync(5000);
        await ready;
        expect(save.mock.calls[0][0].aborted).toBe(true);
        expect(pendingBrickHello(room)).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops retrying an unjoined bot and lets a later open try again", async () => {
        const room = {};
        const save = vi.fn(() => Promise.resolve("wait" as const));
        const ready = startBrickHello(room, "@me:chat", "brick", save);
        await vi.advanceTimersByTimeAsync(5000);
        await ready;
        const calls = save.mock.calls.length;
        expect(calls).toBeGreaterThan(1);
        await vi.advanceTimersByTimeAsync(10000);
        expect(save).toHaveBeenCalledTimes(calls);
        const retry = vi.fn(() => Promise.resolve("saved" as const));
        await startBrickHello(room, "@me:chat", "brick", retry);
        expect(retry).toHaveBeenCalledOnce();
    });

    it("leaves pending words free to send on an unavailable or older server", async () => {
        const attempts = [() => Promise.resolve("unavailable" as const), () => Promise.reject(new Error("offline"))];
        const rooms = attempts.map(() => ({}));
        await Promise.all(
            attempts.map((attempt, index) =>
                expect(startBrickHello(rooms[index], "@me:chat", "brick", attempt)).resolves.toBeUndefined()
            )
        );
        for (const room of rooms) expect(pendingBrickHello(room)).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("only recognizes a literal true marker and keeps the actual Matrix sender for the partner check", () => {
        const partner = "@bot_own:chat";
        const content = { msgtype: "m.text", "universe.brick_hello": true, sender: partner };
        expect(brickHelloSender(partner, content)).toBe(partner);
        expect(brickHelloSender("@other:chat", content)).not.toBe(partner);
        expect(brickHelloSender("@bot_own:elsewhere", content)).not.toBe(partner);
        expect(brickHelloSender(partner, { ...content, msgtype: "m.notice" })).toBeUndefined();
        expect(brickHelloSender(partner, { ...content, "universe.brick_hello": "true" })).toBeUndefined();
        expect(brickHelloSender(partner, { msgtype: "m.text" })).toBeUndefined();
    });
});
