import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeetGuestView } from "@workadventure/shared-utils/src/Meet/meet";
import { createGuestFlow, MEET_POLL_MS } from "../../../src/front/Meet/GuestFlow";
import { MeetApiError } from "../../../src/front/Meet/MeetApi";

const PASS = { url: "ws://media", token: "t", epoch: 1 };

function setup(stored?: string) {
    const storage = new Map<string, string>(stored ? [["meet:abc", stored]] : []);
    let view: MeetGuestView = { status: "waiting", hostName: "Omar", returning: false };
    const api = {
        link: vi.fn(() => Promise.resolve({ status: "live" as const, hostName: "Omar" })),
        knock: vi.fn(() => Promise.resolve({ secret: "s1", view })),
        guest: vi.fn(() => Promise.resolve(view)),
        leave: vi.fn(() => Promise.resolve({})),
    };
    const usePass = vi.fn();
    const hangUp = vi.fn();
    const flow = createGuestFlow({
        api,
        code: "abc",
        storage: {
            getItem: (key) => storage.get(key) ?? null,
            setItem: (key, value) => void storage.set(key, value),
        },
        usePass,
        epoch: () => undefined,
        hangUp,
    });
    return { flow, api, usePass, hangUp, storage, answer: (next: MeetGuestView) => (view = next) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createGuestFlow", () => {
    it("asks nothing of the server's door until the person asks to join", async () => {
        const { flow, api } = setup();
        await flow.open();
        expect(get(flow.state)).toEqual({ screen: "form", hostName: "Omar", busy: false, failed: false });
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * 3);
        expect(api.knock).not.toHaveBeenCalled();
        expect(api.guest).not.toHaveBeenCalled();
    });

    it("waits, then joins with the pass the host's yes brings", async () => {
        const { flow, usePass, storage, answer } = setup();
        await flow.open();
        await flow.askToJoin("Sara");
        expect(get(flow.state).screen).toBe("waiting");
        expect(storage.get("meet:abc")).toBe("s1");
        expect(usePass).not.toHaveBeenCalled();

        answer({ status: "in", hostName: "Omar", pass: PASS });
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS);
        expect(get(flow.state).screen).toBe("call");
        expect(usePass).toHaveBeenCalledWith(PASS);
    });

    it("drops the media room and stops asking once the call has ended", async () => {
        const { flow, api, hangUp, answer } = setup();
        await flow.open();
        await flow.askToJoin("Sara");
        answer({ status: "ended", hostName: "Omar" });
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS);
        expect(get(flow.state)).toEqual({ screen: "ended", hostName: "Omar" });
        expect(hangUp).toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * 3);
        expect(api.guest).toHaveBeenCalledTimes(1);
    });

    it("goes straight back to the door for someone who was here before", async () => {
        const { flow, api, answer } = setup("s1");
        answer({ status: "waiting", hostName: "Omar", returning: true });
        await flow.open();
        expect(api.knock).toHaveBeenCalledWith("abc", undefined, "s1");
        expect(get(flow.state)).toEqual({ screen: "waiting", hostName: "Omar", returning: true });
    });

    it("starts over when the server no longer knows the browser", async () => {
        const { flow, api } = setup("old");
        api.knock.mockRejectedValueOnce(new MeetApiError(404, "not_found"));
        await flow.open();
        expect(get(flow.state).screen).toBe("form");
        await flow.askToJoin("Sara");
        expect(api.knock).toHaveBeenLastCalledWith("abc", "Sara", undefined);
    });

    it("leaves at once and tells the server", async () => {
        const { flow, api, hangUp } = setup();
        await flow.open();
        await flow.askToJoin("Sara");
        await flow.leave();
        expect(get(flow.state).screen).toBe("left");
        expect(hangUp).toHaveBeenCalled();
        expect(api.leave).toHaveBeenCalledWith("abc", "s1");
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * 2);
        expect(api.guest).not.toHaveBeenCalled();
    });

    it("keeps asking after a failed poll", async () => {
        const { flow, api } = setup();
        await flow.open();
        await flow.askToJoin("Sara");
        api.guest.mockRejectedValueOnce(new Error("offline"));
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * 2);
        expect(api.guest).toHaveBeenCalledTimes(2);
    });

    it("says there were too many tries, and keeps its place for the next one", async () => {
        const { flow, api } = setup("s1");
        api.knock.mockRejectedValueOnce(new MeetApiError(429, "too_many"));
        await flow.open();
        expect(get(flow.state)).toMatchObject({ screen: "form", tooMany: true, failed: false });
        await flow.askToJoin("Sara");
        expect(api.knock).toHaveBeenLastCalledWith("abc", "Sara", "s1");
        expect(get(flow.state).screen).toBe("waiting");
    });

    it("says so when asking again is refused", async () => {
        const { flow, api, answer } = setup();
        await flow.open();
        await flow.askToJoin("Sara");
        answer({ status: "declined", hostName: "Omar", canAskAgain: true });
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS);
        api.knock.mockRejectedValueOnce(new MeetApiError(429, "too_many"));
        await flow.askAgain();
        expect(get(flow.state)).toMatchObject({ screen: "form", hostName: "Omar", tooMany: true });
    });
});
