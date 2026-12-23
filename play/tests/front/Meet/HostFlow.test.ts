import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeetHostView } from "@workadventure/shared-utils/src/Meet/meet";
import { MEET_POLL_MS } from "../../../src/front/Meet/GuestFlow";
import { createHostFlow } from "../../../src/front/Meet/HostFlow";
import { MeetApiError } from "../../../src/front/Meet/MeetApi";

const SARA = { id: "g1", name: "Sara" };

function setup() {
    let view: MeetHostView = { status: "live", hostName: "Omar", expiresAt: 0, waiting: [SARA], people: [] };
    const api = {
        hostState: vi.fn(() => Promise.resolve(view)),
        admit: vi.fn(() => Promise.resolve({})),
        decline: vi.fn(() => Promise.resolve({})),
        remove: vi.fn(() => Promise.resolve({})),
        end: vi.fn(() => Promise.resolve({})),
    };
    const onEnded = vi.fn();
    const flow = createHostFlow({ api, code: "abc", usePass: vi.fn(), epoch: () => 1, onEnded });
    return { flow, api, onEnded, answer: (next: MeetHostView) => (view = next) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createHostFlow", () => {
    it("shows who is at the door and passes on the host's yes", async () => {
        const { flow, api } = setup();
        flow.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(get(flow.state).waiting).toEqual([SARA]);
        await flow.admit("g1");
        expect(api.admit).toHaveBeenCalledWith("abc", "g1");
        flow.destroy();
    });

    it("says when the call is full", async () => {
        const { flow, api } = setup();
        api.admit.mockRejectedValueOnce(new MeetApiError(409, "full"));
        await flow.admit("g1");
        expect(get(flow.state).refusal).toBe("full");
        flow.destroy();
    });

    it("removes only someone who is in", async () => {
        const { flow, api, answer } = setup();
        answer({ status: "live", hostName: "Omar", expiresAt: 0, waiting: [], people: [SARA] });
        flow.start();
        await vi.advanceTimersByTimeAsync(0);
        await flow.remove("someone-else");
        expect(api.remove).not.toHaveBeenCalled();
        await flow.remove("g1");
        expect(api.remove).toHaveBeenCalledWith("abc", "g1");
        flow.destroy();
    });

    it("ends the call for everyone, once", async () => {
        const { flow, api, onEnded } = setup();
        flow.start();
        await flow.end();
        expect(api.end).toHaveBeenCalledWith("abc");
        expect(onEnded).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * 2);
        expect(api.hostState).toHaveBeenCalledTimes(1);
    });

    it("closes when the server no longer has the call", async () => {
        const { flow, api, onEnded } = setup();
        api.hostState.mockRejectedValueOnce(new MeetApiError(404, "not_found"));
        flow.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(onEnded).toHaveBeenCalledTimes(1);
    });
});
