import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeetHostView } from "@workadventure/shared-utils/src/Meet/meet";
import { MEET_POLL_MS } from "../../../src/front/Meet/GuestFlow";
import {
    createHostFlow,
    END_AGAIN_AFTER_MS,
    END_TIMEOUT_MS,
    END_WARNING_MS,
    HOST_LOST_AFTER,
} from "../../../src/front/Meet/HostFlow";
import { MeetApiError } from "../../../src/front/Meet/MeetApi";

const SARA = { id: "g1", name: "Sara" };

function setup() {
    let view: MeetHostView = { status: "live", hostName: "Omar", expiresAt: 0, waiting: [SARA], people: [] };
    const api = {
        hostState: vi.fn(() => Promise.resolve(view)),
        admit: vi.fn(() => Promise.resolve({})),
        decline: vi.fn(() => Promise.resolve({})),
        declineAll: vi.fn(() => Promise.resolve({})),
        remove: vi.fn(() => Promise.resolve({})),
        end: vi.fn(() => Promise.resolve({})),
    };
    const onEnded = vi.fn();
    const media: { epoch: number | undefined } = { epoch: 1 };
    const flow = createHostFlow({ api, code: "abc", usePass: vi.fn(), epoch: () => media.epoch, onEnded });
    return { flow, api, onEnded, media, answer: (next: MeetHostView) => (view = next) };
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

    it("asks the server to remove, also someone it no longer lists as in", async () => {
        const { flow, api } = setup();
        flow.start();
        await vi.advanceTimersByTimeAsync(0);
        await flow.remove("left-a-moment-ago");
        expect(api.remove).toHaveBeenCalledWith("abc", "left-a-moment-ago");
        flow.destroy();
    });

    it("says Not now to everyone at once", async () => {
        const { flow, api, answer } = setup();
        flow.start();
        await vi.advanceTimersByTimeAsync(0);
        answer({ status: "live", hostName: "Omar", expiresAt: 0, waiting: [], people: [] });
        await flow.declineAll();
        expect(api.declineAll).toHaveBeenCalledWith("abc");
        expect(get(flow.state).waiting).toEqual([]);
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

    it("stays open while its media room is up, even if the server answering does not know the call", async () => {
        const { flow, api, onEnded } = setup();
        api.hostState.mockRejectedValue(new MeetApiError(404, "not_found"));
        flow.start();
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * HOST_LOST_AFTER * 3);
        expect(onEnded).not.toHaveBeenCalled();
        expect(get(flow.state).outOfTouch).toBe(true);
        flow.destroy();
    });

    it("closes when the media room is gone and the server keeps not knowing the call", async () => {
        const { flow, api, onEnded, media } = setup();
        media.epoch = undefined;
        api.hostState.mockRejectedValue(new MeetApiError(404, "not_found"));
        flow.start();
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * (HOST_LOST_AFTER - 2));
        expect(onEnded).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS * 2);
        expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it("does not close on a red button the server did not take, until it is tapped again", async () => {
        const { flow, api, onEnded } = setup();
        api.end.mockRejectedValue(new MeetApiError(404, "not_found"));
        flow.start();
        await flow.end();
        expect(onEnded).not.toHaveBeenCalled();
        expect(get(flow.state).endFailed).toBe(true);
        await vi.advanceTimersByTimeAsync(END_AGAIN_AFTER_MS);
        await flow.end();
        expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it("takes a double tap as one, while the end is still on its way", async () => {
        const { flow, api, onEnded } = setup();
        let refuse: (error: Error) => void = () => {};
        api.end.mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    refuse = reject;
                })
        );
        flow.start();
        const first = flow.end();
        await flow.end();
        expect(api.end).toHaveBeenCalledTimes(1);
        refuse(new MeetApiError(500, undefined));
        await first;
        expect(onEnded).not.toHaveBeenCalled();
        expect(get(flow.state).endFailed).toBe(true);
        flow.destroy();
    });

    it("warns when the end never answers, keeps asking how the call stands, and takes the next tap", async () => {
        const { flow, api, onEnded } = setup();
        api.end.mockImplementation(() => new Promise(() => {}));
        flow.start();
        const first = flow.end();
        await vi.advanceTimersByTimeAsync(END_TIMEOUT_MS);
        await first;
        expect(onEnded).not.toHaveBeenCalled();
        expect(get(flow.state).endFailed).toBe(true);
        const asked = api.hostState.mock.calls.length;
        await vi.advanceTimersByTimeAsync(MEET_POLL_MS);
        expect(api.hostState.mock.calls.length).toBeGreaterThan(asked);
        await vi.advanceTimersByTimeAsync(END_AGAIN_AFTER_MS);
        const second = flow.end();
        await vi.advanceTimersByTimeAsync(END_TIMEOUT_MS);
        await second;
        expect(api.end).toHaveBeenCalledTimes(2);
        expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it("does not leave on the second tap of a double tap when the end fails at once", async () => {
        const { flow, api, onEnded } = setup();
        api.end.mockRejectedValue(new Error("offline"));
        flow.start();
        await flow.end();
        await vi.advanceTimersByTimeAsync(END_AGAIN_AFTER_MS / 4);
        await flow.end();
        expect(onEnded).not.toHaveBeenCalled();
        expect(get(flow.state).endFailed).toBe(true);
        flow.destroy();
    });

    it("takes the warning down after a while, and then warns again before it would leave", async () => {
        const { flow, api, onEnded } = setup();
        api.end.mockRejectedValue(new MeetApiError(500, undefined));
        flow.start();
        await flow.end();
        await vi.advanceTimersByTimeAsync(END_WARNING_MS);
        expect(get(flow.state).endFailed).toBe(false);
        await flow.end();
        expect(onEnded).not.toHaveBeenCalled();
        expect(get(flow.state).endFailed).toBe(true);
        flow.destroy();
    });
});
