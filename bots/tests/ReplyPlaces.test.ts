/** The places replies hold in people's limits while this server makes them. Orbit is a stand-in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REPLY_PLACE_BEAT_MS, ReplyPlaces } from "../ai/ReplyPlaces";

const orbit = () => ({ replyPlaces: vi.fn(async (_body: unknown) => undefined) });

describe("reply places", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("renews every reply being made in one call, until Orbit has each one's usage", async () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        places.hold("bot-1", "$a", admin);
        places.hold("bot-2", "$b", admin);
        await vi.advanceTimersByTimeAsync(REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces).toHaveBeenCalledTimes(1);
        expect(admin.replyPlaces).toHaveBeenLastCalledWith({ renew: [{ botId: "bot-1", replyId: "$a" }, { botId: "bot-2", replyId: "$b" }] });

        places.reported("bot-1", "$a");
        places.confirmed("bot-1", "$a");
        await vi.advanceTimersByTimeAsync(REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces).toHaveBeenLastCalledWith({ renew: [{ botId: "bot-2", replyId: "$b" }] });

        // Reported and not confirmed: still renewed, and the end of the turn leaves it alone
        places.reported("bot-2", "$b");
        places.giveBack("bot-2", "$b");
        await vi.advanceTimersByTimeAsync(REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces).toHaveBeenLastCalledWith({ renew: [{ botId: "bot-2", replyId: "$b" }] });

        places.confirmed("bot-2", "$b");
        await vi.advanceTimersByTimeAsync(10 * REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces).toHaveBeenCalledTimes(3);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("gives back a place that has no usage coming, once, and never one already reported", () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        places.hold("bot-1", "$a", admin);
        places.giveBack("bot-1", "$a");
        places.giveBack("bot-1", "$a");
        places.hold("bot-1", "$b", admin);
        places.reported("bot-1", "$b");
        places.giveBack("bot-1", "$b");
        expect(admin.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$a" }] }]]);
    });

    it("keeps a place whose earlier report is still on its way when a later try ends without one", async () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        places.hold("bot-1", "$a", admin);
        places.reported("bot-1", "$a");
        places.hold("bot-1", "$a", admin);
        places.giveBack("bot-1", "$a");
        await vi.advanceTimersByTimeAsync(REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces.mock.calls).toEqual([[{ renew: [{ botId: "bot-1", replyId: "$a" }] }]]);
        places.confirmed("bot-1", "$a");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("lets a try give back only the place it took", () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        const earlier = places.hold("bot-1", "$a", admin);
        const newer = places.hold("bot-1", "$a", admin);
        places.giveBack("bot-1", "$a", earlier);
        expect(admin.replyPlaces).not.toHaveBeenCalled();
        places.giveBack("bot-1", "$a", newer);
        expect(admin.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$a" }] }]]);
    });

    it("lets a place lapse, without calling it ended, once its last report could not be delivered", async () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        places.hold("bot-1", "$a", admin);
        places.reported("bot-1", "$a");
        places.reported("bot-1", "$a");
        places.lost("bot-1", "$a");
        await vi.advanceTimersByTimeAsync(REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces).toHaveBeenLastCalledWith({ renew: [{ botId: "bot-1", replyId: "$a" }] });
        places.lost("bot-1", "$a");
        places.giveBack("bot-1", "$a");
        await vi.advanceTimersByTimeAsync(10 * REPLY_PLACE_BEAT_MS);
        expect(admin.replyPlaces).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("renews in groups Orbit takes, at most a thousand places each", async () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        for (let index = 0; index < 2_001; index += 1) places.hold("bot-1", `$${index}`, admin);
        await vi.advanceTimersByTimeAsync(REPLY_PLACE_BEAT_MS);
        const groups = admin.replyPlaces.mock.calls.map((call) => (call[0] as { renew: { replyId: string }[] }).renew);
        expect(groups.map((group) => group.length)).toEqual([1_000, 1_000, 1]);
        expect(new Set(groups.flat().map((one) => one.replyId)).size).toBe(2_001);
    });

    it("gives up a voice note no reply was asked for, and leaves one that was asked for to its turn", () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        places.hold("bot-1", "$answered", admin);
        places.noReply("bot-1", "$answered", admin);
        places.noReply("bot-1", "$unheard", admin);
        expect(admin.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$unheard" }] }]]);
    });

    it("never calls a reply still holding its place ended, however many came after it", () => {
        const places = new ReplyPlaces();
        const admin = orbit();
        places.hold("bot-1", "$early", admin);
        places.reported("bot-1", "$early");
        for (let index = 0; index < 2_000; index += 1) places.hold("bot-1", `$${index}`, admin);
        places.noReply("bot-1", "$early", admin);
        expect(admin.replyPlaces).not.toHaveBeenCalled();
    });

    it("carries on when Orbit can't be told", async () => {
        const places = new ReplyPlaces();
        const admin = { replyPlaces: vi.fn(async () => Promise.reject(new Error("down"))) };
        places.hold("bot-1", "$a", admin);
        await vi.advanceTimersByTimeAsync(2 * REPLY_PLACE_BEAT_MS);
        places.giveBack("bot-1", "$a");
        expect(admin.replyPlaces).toHaveBeenCalledTimes(3);
    });
});
