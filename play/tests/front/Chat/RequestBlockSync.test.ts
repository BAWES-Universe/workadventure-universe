import { writable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BlackListManager } from "../../../src/front/WebRtc/BlackListManager";
import type { FriendsState } from "../../../src/front/Chat/Stores/FriendsStore";
import { startRequestBlockSync } from "../../../src/front/Chat/Services/RequestBlockSync";

vi.mock("../../../src/front/Chat/Stores/FriendsStore", () => ({ friendsStore: {} }));
vi.mock("../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: { getLocalUser: () => JSON.parse(localStorage.getItem("localUser") ?? "null") },
}));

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
    const sync = startRequestBlockSync({ subscribe: state.subscribe, act }, blocks);
    return { state, act, blocks, sync };
}

const pause = (ms: number) =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
    });

describe("startRequestBlockSync", () => {
    beforeEach(() => localStorage.clear());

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

    it("tries a failed call again on a timer, with no new list", async () => {
        vi.useFakeTimers();
        const { act, blocks } = setup();
        act.mockRejectedValueOnce(new Error("Orbit is down"));
        act.mockResolvedValueOnce({ relationship: "", error: "rate_limited" });
        blocks.blackList("omar");
        await vi.advanceTimersByTimeAsync(5_000);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(act.mock.calls).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(act.mock.calls).toHaveLength(3);
        vi.useRealTimers();
    });

    it("lifts a block it put back once the list drops it, but not one chosen here", async () => {
        const { state, blocks, act } = setup();
        blocks.blackList("lina");
        state.set(ready(["omar"]));
        await settle();
        state.set(ready([]));
        await settle();
        expect(blocks.isBlackListed("omar")).toBe(false);
        expect(blocks.isBlackListed("lina")).toBe(true);
        expect(act.mock.calls).toEqual([["lina", "block_requests"]]);
    });

    it("tells Orbit of chat blocks by chat address: older ones, new ones and lifted ones, with the person away", async () => {
        const { act, sync } = setup();
        const ignored = writable(["@old:chat"]);
        sync.watchChatBlocks(ignored);
        await settle();
        ignored.set(["@old:chat", "@omar:chat"]);
        await settle();
        ignored.set(["@omar:chat"]);
        await settle();
        expect(act.mock.calls).toEqual([
            ["@old:chat", "block_requests"],
            ["@omar:chat", "block_requests"],
            ["@old:chat", "unblock_requests"],
        ]);
    });

    it("sends many saved chat blocks one at a time, stops at the limit, and lets a new choice go first", async () => {
        vi.useFakeTimers();
        const { act, blocks, sync } = setup();
        let left = 3;
        act.mockImplementation(() =>
            left-- > 0
                ? Promise.resolve({ relationship: "none", error: "" })
                : Promise.reject(new Error("rate_limited"))
        );
        sync.watchChatBlocks(writable(["@a:c", "@b:c", "@c:c", "@d:c", "@e:c"]));
        await vi.advanceTimersByTimeAsync(0);
        expect(act.mock.calls.map(([who]) => who)).toEqual(["@a:c", "@b:c", "@c:c", "@d:c"]);
        blocks.blackList("omar");
        left = 10;
        await vi.advanceTimersByTimeAsync(5_000);
        expect(act.mock.calls.slice(4).map(([who]) => who)).toEqual(["omar", "@d:c", "@e:c"]);
        vi.useRealTimers();
    });

    it("the last choice wins when someone is unblocked in chat and then blocked from their card", async () => {
        const { act, blocks, sync } = setup();
        const kept = new Set<string>();
        // The chat one takes longer to arrive
        act.mockImplementation(async (who: string, action: string) => {
            await pause(who.startsWith("@") ? 10 : 0);
            if (action === "block_requests") kept.add("omar");
            else kept.delete("omar");
            return { relationship: "none", error: "" };
        });
        const ignored = writable(["@omar:chat"]);
        sync.watchChatBlocks(ignored);
        await pause(30);
        ignored.set([]);
        blocks.blackList("omar");
        await pause(60);
        expect([...kept]).toEqual(["omar"]);
    });

    it("lifts and puts back here what another device chose after Orbit agreed with this page", async () => {
        const { state, blocks } = setup();
        blocks.blackList("omar");
        await settle();
        state.set(ready(["omar"]));
        state.set(ready([]));
        expect(blocks.isBlackListed("omar")).toBe(false);
        await settle();
        state.set(ready([]));
        state.set(ready(["omar"]));
        expect(blocks.isBlackListed("omar")).toBe(true);
    });

    it("sends an unblock the last page could not, and does not put the block back", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const first = setup();
        first.act.mockRejectedValue(new Error("not connected"));
        first.blocks.blackList("omar");
        first.blocks.cancelBlackList("omar");
        await settle();
        first.sync.stop();

        const second = setup();
        second.state.set(ready(["omar"]));
        await settle();
        expect(second.blocks.isBlackListed("omar")).toBe(false);
        expect(second.act.mock.calls).toEqual([["omar", "unblock_requests"]]);
        second.sync.stop();

        const third = setup();
        await settle();
        expect(third.act).not.toHaveBeenCalled();
        third.sync.stop();
    });

    it("keeps what was not sent to the account that chose it, and for a day", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const first = setup();
        first.act.mockRejectedValue(new Error("not connected"));
        first.blocks.blackList("omar");
        await settle();
        first.sync.stop();

        localStorage.setItem("localUser", JSON.stringify({ uuid: "someone-else" }));
        const other = setup();
        await settle();
        expect(other.act).not.toHaveBeenCalled();
        other.sync.stop();

        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const late = Date.now() + 25 * 60 * 60 * 1000;
        const clock = vi.spyOn(Date, "now").mockReturnValue(late);
        const next = setup();
        await settle();
        expect(next.act).not.toHaveBeenCalled();
        next.sync.stop();
        clock.mockRestore();
    });
});
