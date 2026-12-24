import { writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { BlackListManager } from "../../../src/front/WebRtc/BlackListManager";
import type { FriendsState } from "../../../src/front/Chat/Stores/FriendsStore";
import { startRequestBlockSync } from "../../../src/front/Chat/Services/RequestBlockSync";

vi.mock("../../../src/front/Chat/Stores/FriendsStore", () => ({ friendsStore: {} }));

const ready = (requestBlocked: string[]) =>
    ({
        status: "ready",
        list: { friends: [], incoming: [], outgoing: [], blocked: [], requestBlocked },
    } as FriendsState);

const settle = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });

function setup() {
    const state = writable<FriendsState>({ status: "signedOut" });
    const act = vi.fn().mockResolvedValue({ relationship: "none", error: "" });
    const blocks = new BlackListManager();
    startRequestBlockSync({ subscribe: state.subscribe, act }, blocks);
    return { state, act, blocks };
}

describe("startRequestBlockSync", () => {
    it("tells Orbit of a block and of lifting it", async () => {
        const { act, blocks } = setup();
        blocks.blackList("omar");
        await settle();
        blocks.cancelBlackList("omar");
        await settle();
        expect(act.mock.calls).toEqual([
            ["omar", "block_requests"],
            ["omar", "unblock_requests"],
        ]);
    });

    it("puts kept blocks back after a reload without sending them again", async () => {
        const { state, act, blocks } = setup();
        state.set(ready(["omar"]));
        await settle();
        expect(blocks.isBlackListed("omar")).toBe(true);
        expect(act).not.toHaveBeenCalled();
    });

    it("does not put back a block lifted here when an older list still names it", async () => {
        const { state, blocks } = setup();
        state.set(ready(["omar"]));
        blocks.cancelBlackList("omar");
        state.set(ready(["omar"]));
        await settle();
        expect(blocks.isBlackListed("omar")).toBe(false);
    });

    it("sends what did not get through again with the next list, and ends on any answer", async () => {
        const { state, act, blocks } = setup();
        act.mockRejectedValueOnce(new Error("not connected"));
        act.mockResolvedValueOnce({ relationship: "", error: "player_not_found" });
        blocks.blackList("omar");
        await settle();
        state.set(ready([]));
        await settle();
        state.set(ready([]));
        await settle();
        expect(act.mock.calls).toEqual([
            ["omar", "block_requests"],
            ["omar", "block_requests"],
        ]);
    });

    it("sends the last choice when it changes while the call is out", async () => {
        const { act, blocks } = setup();
        blocks.blackList("omar");
        blocks.cancelBlackList("omar");
        await settle();
        await settle();
        expect(act.mock.calls.at(-1)).toEqual(["omar", "unblock_requests"]);
    });
});
