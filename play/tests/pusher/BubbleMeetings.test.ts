import { describe, expect, it, vi } from "vitest";
import { BubbleMeetings, type MeetingSocket } from "../../src/pusher/services/BubbleMeetings";

const ROOM = "https://play.test/@/acme/office/lobby";
const BUBBLE = `${ROOM}#1#123`;

function socket(userUuid: string, isLogged = true): MeetingSocket {
    const data = { userUuid, isLogged, roomId: ROOM, disconnecting: false };
    return { getUserData: () => data };
}

function setup() {
    const record = vi.fn((_userUuid: string, _otherUuids: string[], _playUri: string) => Promise.resolve());
    return { record, meetings: new BubbleMeetings<MeetingSocket>(record) };
}

describe("BubbleMeetings", () => {
    it("records each pair once, when the second player joins", () => {
        const { record, meetings } = setup();
        const alice = socket("alice");
        meetings.joined(alice, BUBBLE);
        expect(record).not.toHaveBeenCalled();
        meetings.joined(socket("bob"), BUBBLE);
        meetings.joined(alice, BUBBLE);
        expect(record.mock.calls).toEqual([["bob", ["alice"], ROOM]]);
        meetings.joined(socket("carol"), BUBBLE);
        expect(record.mock.calls[1]).toEqual(["carol", ["alice", "bob"], ROOM]);
    });

    it("never records a guest, on either side", () => {
        const { record, meetings } = setup();
        meetings.joined(socket("guest", false), BUBBLE);
        meetings.joined(socket("alice"), BUBBLE);
        meetings.joined(socket("guest2", false), BUBBLE);
        expect(record).not.toHaveBeenCalled();
    });

    it("forgets who left the bubble or closed their tab", () => {
        const { record, meetings } = setup();
        const alice = socket("alice");
        const bob = socket("bob");
        meetings.joined(alice, BUBBLE);
        meetings.left(alice, BUBBLE);
        meetings.joined(bob, BUBBLE);
        meetings.closed(bob);
        meetings.joined(socket("carol"), BUBBLE);
        expect(record).not.toHaveBeenCalled();
    });

    it("does not count a player's second tab as someone met, and survives the admin failing", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const record = vi.fn(() => Promise.reject(new Error("down")));
        const meetings = new BubbleMeetings<MeetingSocket>(record);
        meetings.joined(socket("alice"), BUBBLE);
        meetings.joined(socket("alice"), BUBBLE);
        expect(record).not.toHaveBeenCalled();
        meetings.joined(socket("bob"), BUBBLE);
        await Promise.resolve();
        await Promise.resolve();
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});
