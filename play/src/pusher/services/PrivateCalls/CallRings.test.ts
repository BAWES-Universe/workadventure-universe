import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrivateCallEvent, PrivateCallHistory } from "@workadventure/messages";
import { CallRings, RECONNECT_MS, type Permission } from "./CallRings";
import { ownsPrivateSpace } from "./Grants";
import { DEFAULT_FORGET_AFTER_MS, DEFAULT_RING_MS, DEFAULT_WAITS_MS } from "./RingPolicy";

function tab(userUuid: string) {
    const data = { name: userUuid, userUuid, disconnecting: false, isLogged: true };
    return { getUserData: () => data, data, quiet: false, events: [] as PrivateCallEvent[] };
}

function setup() {
    const a = tab("A");
    const b = tab("B");
    const second = tab("B");
    const c = tab("C");
    const tabs = [a, b, second, c];
    const history: PrivateCallHistory[] = [];
    const check = vi.fn(
        async (_: string, targetUuid: string): Promise<Permission> => ({
            allowed: true,
            isFriend: true,
            name: targetUuid,
            targetUuid,
            chatId: "@" + targetUuid,
        })
    );
    const evict = vi.fn(async () => undefined);
    const calls = new CallRings<ReturnType<typeof tab>>({
        sockets: (uuid) => tabs.filter((t) => t.data.userUuid === uuid && !t.data.disconnecting),
        quiet: (s) => s.quiet,
        check,
        event: (s, event) => s.events.push(event),
        record: (_s, event) => history.push(event),
        evict,
        ringMs: DEFAULT_RING_MS,
        waits: DEFAULT_WAITS_MS,
        forgetMs: DEFAULT_FORGET_AFTER_MS,
    });
    const ring = async () => {
        await calls.start(a, "B", "one");
        return a.events[0].callId;
    };
    return { a, b, second, c, tabs, calls, history, check, evict, ring };
}

const last = (t: ReturnType<typeof tab>) => t.events[t.events.length - 1];
beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
});

describe("Private calls across tabs", () => {
    it("turns crossing starts into a single answered call", async () => {
        const { a, b, calls, history } = setup();
        await Promise.all([calls.start(a, "B", "one"), calls.start(b, "A", "two")]);
        expect(last(a).phase).toBe("active");
        expect(last(b).spaceName).toBe(last(a).spaceName);
        expect(new Set([...a.events, ...b.events].map((event) => event.callId)).size).toBe(1);
        vi.advanceTimersByTime(DEFAULT_RING_MS);
        expect(history).toHaveLength(0);
    });

    it("selects only the first of two answers, with no space on the other tab", async () => {
        const { a, b, second, calls, ring } = setup();
        const id = await ring();
        expect([last(b).phase, last(second).phase]).toEqual(["incoming", "incoming"]);
        const results = await Promise.all([calls.answer(b, id, "two"), calls.answer(second, id, "other")]);
        expect(results.sort()).toEqual(["gone", "ok"]);
        expect(last(b).phase).toBe("active");
        expect(last(second)).toMatchObject({ phase: "elsewhere", spaceName: "" });
        expect(calls.stop(second, id, true)).toBe("gone");
        expect(last(a).phase).toBe("active");
    });

    it("Not now clears every card and writes once, even across the old expiry", async () => {
        const { b, second, history, calls, ring } = setup();
        const id = await ring();
        calls.stop(second, id, true);
        expect([last(b).phase, last(second).phase]).toEqual(["ended", "ended"]);
        vi.advanceTimersByTime(DEFAULT_RING_MS);
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({ callId: id, missed: true });
    });

    it("a tap racing expiry cannot start the call", async () => {
        const { a, b, calls, ring } = setup();
        const id = await ring();
        const answer = calls.answer(b, id, "two");
        vi.advanceTimersByTime(DEFAULT_RING_MS);
        expect(await answer).toBe("gone");
        expect(last(a).phase).toBe("missed");
    });

    it("cancelling on the caller's device beats an in-flight answer", async () => {
        const { a, b, calls, ring, history } = setup();
        const id = await ring();
        const answer = calls.answer(b, id, "two");
        calls.stop(a, id, false);
        expect(await answer).toBe("gone");
        expect(history).toHaveLength(0);
    });

    it("blocks during ringing, during a call and while Orbit is resolving an address", async () => {
        for (const when of ["checking", "ringing", "active"]) {
            const { a, b, calls, ring, history, check } = setup();
            if (when === "checking") {
                const start = calls.start(a, "@B", "one");
                calls.changed("B", "A", true);
                expect(await start).toBe("denied");
                expect(b.events).toHaveLength(0);
            } else {
                const id = await ring();
                if (when === "active") await calls.answer(b, id, "two");
                const space = last(a).spaceName;
                calls.changed("B", "A", true);
                expect([last(a).phase, last(b).phase]).toEqual(["ended", "ended"]);
                expect(ownsPrivateSpace(b.data, space)).toBe(false);
                expect(await calls.answer(b, id, "two")).toBe("gone");
            }
            check.mockResolvedValue({ allowed: false, isFriend: false });
            expect(await calls.start(a, "B", "one")).toBe("denied");
            expect(history).toHaveLength(0);
        }
    });

    it("discloses the same outcome for a decline, quiet tab, timeout and hidden offline", async () => {
        const results = [];
        for (const reason of ["decline", "quiet", "timeout", "offline"]) {
            const { a, b, second, history, calls, ring } = setup();
            if (reason === "quiet") second.quiet = true;
            if (reason === "offline") b.data.disconnecting = second.data.disconnecting = true;
            const id = await ring();
            if (reason === "quiet" || reason === "offline") expect(b.events).toHaveLength(0);
            if (reason === "decline") calls.stop(b, id, true);
            if (reason === "timeout") vi.advanceTimersByTime(DEFAULT_RING_MS);
            expect(last(a).phase).toBe("missed");
            expect(history).toHaveLength(1);
            results.push(a.events.map(({ callId, startedAt, ...rest }) => rest));
        }
        for (const result of results) expect(result).toEqual(results[0]);
    });

    it("does not disturb an occupied callee or lose their first call", async () => {
        const { a, b, c, calls, ring } = setup();
        const id = await ring();
        await calls.answer(b, id, "two");
        await calls.start(c, "B", "three");
        expect(last(c).phase).toBe("missed");
        expect(last(b).callId).toBe(id);
        expect(calls.stop(a, id, false)).toBe("ok");
        expect(last(b).phase).toBe("ended");
    });

    it("quiet status changes stop the ring and retry waits match Invite", async () => {
        const { a, b, calls, ring } = setup();
        await ring();
        calls.quiet("B");
        expect(last(b).phase).toBe("ended");
        expect(await calls.start(a, "B", "one")).toBe("ok");
        calls.quiet("B");
        expect(await calls.start(a, "B", "one")).toBe("wait");
        vi.advanceTimersByTime(DEFAULT_WAITS_MS[1]);
        expect(await calls.start(a, "B", "one")).toBe("ok");
    });

    it("moves to another tab, rotates the name and revokes the old owner first", async () => {
        const { a, b, second, c, calls, ring, evict } = setup();
        const id = await ring();
        await calls.answer(b, id, "two");
        const space = last(b).spaceName;
        expect(ownsPrivateSpace(b.data, space)).toBe(true);
        expect(ownsPrivateSpace(c.data, space)).toBe(false);
        expect(await calls.sync(c, "three", id)).toBe("gone");
        await calls.sync(second, "other", id);
        expect(last(b).phase).toBe("elsewhere");
        expect(ownsPrivateSpace(b.data, space)).toBe(false);
        expect(last(a).spaceName).not.toBe(space);
        expect(ownsPrivateSpace(second.data, last(a).spaceName)).toBe(true);
        expect(evict).toHaveBeenCalledTimes(2);
        expect(calls.stop(b, id, false)).toBe("gone");
    });

    it("only the lost page resumes automatically, then a second loss times out once", async () => {
        const { a, b, second, tabs, calls, ring, history } = setup();
        const id = await ring();
        await calls.answer(b, id, "two");
        b.data.disconnecting = true;
        calls.closed(b);
        expect(last(a).phase).toBe("reconnecting");
        await calls.sync(second, "other");
        expect(last(second).phase).toBe("elsewhere");
        const back = tab("B");
        tabs.push(back);
        await calls.sync(back, "two");
        expect(last(back).phase).toBe("active");
        vi.advanceTimersByTime(RECONNECT_MS);
        expect(last(a).phase).toBe("active");
        back.data.disconnecting = true;
        calls.closed(back);
        vi.advanceTimersByTime(RECONNECT_MS);
        expect(last(a).phase).toBe("ended");
        expect(history).toHaveLength(1);
        expect(history[0].missed).toBe(false);
    });

    it("rechecks consent before accepting and never reopens a revoked call", async () => {
        const { a, b, calls, check, ring } = setup();
        const id = await ring();
        check.mockResolvedValue({ allowed: false, isFriend: false });
        expect(await calls.answer(b, id, "two")).toBe("gone");
        expect(last(a).phase).toBe("ended");
        expect(last(b).spaceName).toBe("");
    });
});
