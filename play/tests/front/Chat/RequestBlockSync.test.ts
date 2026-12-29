import { writable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BlackListManager } from "../../../src/front/WebRtc/BlackListManager";
import type { FriendsState } from "../../../src/front/Chat/Stores/FriendsStore";
import { startRequestBlockSync } from "../../../src/front/Chat/Services/RequestBlockSync";
import { forgetSentRequestBlocks } from "../../../src/front/Chat/Services/UnsentRequestBlocks";
import type { ChoiceFrom } from "../../../src/front/Chat/Services/UnsentRequestBlocks";

vi.mock("../../../src/front/Chat/Stores/FriendsStore", () => ({ friendsStore: {} }));
vi.mock("../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: { getLocalUser: () => JSON.parse(localStorage.getItem("localUser") ?? "null") },
}));

const ready = (requestBlocked: string[], readAt?: number) =>
    ({
        status: "ready",
        list: { friends: [], incoming: [], outgoing: [], blocked: [], requestBlocked, readAt },
    } as FriendsState);

const settle = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });

function setup(act = vi.fn().mockResolvedValue({ relationship: "none", error: "" })) {
    const state = writable<FriendsState>({ status: "signedOut" });
    const blocks = new BlackListManager();
    const refresh = vi.fn();
    // `act` is told who and what; when each choice was made is asked about on its own
    const sync = startRequestBlockSync(
        { subscribe: state.subscribe, act: (who: string, action: string) => act(who, action), refresh },
        blocks
    );
    return { state, act, blocks, refresh, sync };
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

    it("keeps a choice an older server does not know yet, and sends it again later", async () => {
        vi.useFakeTimers();
        const { act, blocks } = setup();
        act.mockResolvedValueOnce({ relationship: "", error: "unknown_action" });
        blocks.blackList("omar");
        await vi.advanceTimersByTimeAsync(5_000);
        expect(act.mock.calls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(act.mock.calls).toHaveLength(2);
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
        first.blocks.cancelBlackList("omar");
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

    it("holds a block that was not sent on the next page too, before Orbit answers", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const first = setup();
        first.act.mockRejectedValue(new Error("not connected"));
        first.blocks.blackList("omar");
        await settle();
        first.sync.stop();

        const second = setup();
        expect(second.blocks.isBlackListed("omar")).toBe(true);
        await settle();
        // Orbit took it, and another device lifts it later
        second.state.set(ready(["omar"]));
        second.state.set(ready([]));
        expect(second.blocks.isBlackListed("omar")).toBe(false);
        second.sync.stop();
    });

    it("lets the last choice win between two tabs", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const mine = setup();
        mine.act.mockRejectedValue(new Error("not connected"));
        mine.blocks.blackList("omar");
        mine.blocks.blackList("lina");
        await settle();

        let answer: (() => void) | undefined;
        const other = setup(
            vi.fn(
                () =>
                    new Promise((resolve) => {
                        answer = () => resolve({ error: "", relationship: "none" } as never);
                    })
            )
        );
        await settle();
        // The other tab is telling Orbit of the block of omar when both are lifted here
        mine.blocks.cancelBlackList("omar");
        mine.blocks.cancelBlackList("lina");
        await settle();
        answer?.();
        await settle();
        expect(other.act.mock.calls).toEqual([["omar", "block_requests"]]);
        other.state.set(ready([]));
        expect(other.blocks.isBlackListed("omar")).toBe(false);
        expect(other.blocks.isBlackListed("lina")).toBe(false);
        other.sync.stop();
        mine.sync.stop();

        // The next page still knows of both
        const next = setup();
        await settle();
        expect(next.act.mock.calls).toEqual([
            ["omar", "unblock_requests"],
            ["lina", "unblock_requests"],
        ]);
        next.sync.stop();
    });

    it("does not send a chat Block of an earlier page that was lifted since", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const first = setup();
        first.act.mockRejectedValue(new Error("not connected"));
        const ignored = writable<string[]>(["@lina:chat"]);
        first.sync.watchChatBlocks(ignored);
        ignored.set(["@lina:chat", "@omar:chat"]);
        await settle();
        first.sync.stop();

        const second = setup();
        second.sync.watchChatBlocks(writable(["@lina:chat"]));
        await settle();
        expect(second.act.mock.calls).toEqual([["@lina:chat", "block_requests"]]);
        second.sync.stop();
    });

    it("never lets an earlier choice that failed go after a later one, also under the other name", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { state, act, blocks, sync } = setup();
        let offline = true;
        act.mockImplementation((who: string) =>
            who === "@omar:chat" && offline
                ? Promise.reject(new Error("not connected"))
                : Promise.resolve({ relationship: "none", error: "" })
        );
        // The same person: lifted in the chat (which does not get through), then blocked from their card
        blocks.blackList("@omar:chat");
        blocks.cancelBlackList("@omar:chat");
        blocks.blackList("omar");
        await settle();
        await settle();
        expect(act.mock.calls.map(([who]) => who)).not.toContain("omar");
        offline = false;
        state.set(ready([]));
        await settle();
        await settle();
        expect(act.mock.calls.slice(-2)).toEqual([
            ["@omar:chat", "unblock_requests"],
            ["omar", "block_requests"],
        ]);
        sync.stop();
    });

    it("still sends the Blocks after one that Orbit keeps failing on", async () => {
        const { act, blocks, sync } = setup();
        act.mockImplementation((who: string) =>
            who === "omar" ? Promise.reject(new Error("failed")) : Promise.resolve({ relationship: "none", error: "" })
        );
        blocks.blackList("omar");
        blocks.blackList("lina");
        await settle();
        await settle();
        expect(act).toHaveBeenCalledWith("lina", "block_requests");
        sync.stop();
    });

    it("does not let a later choice overtake one that is itself held back", async () => {
        const { act, blocks, sync } = setup();
        act.mockImplementation((who: string) =>
            who === "lina" ? Promise.reject(new Error("failed")) : Promise.resolve({ relationship: "none", error: "" })
        );
        blocks.blackList("@omar:chat");
        await settle();
        // Lina's Block fails, so lifting Omar's chat Block waits for it, and Omar's later Block waits for that
        blocks.blackList("lina");
        blocks.cancelBlackList("@omar:chat");
        blocks.blackList("omar");
        await settle();
        await settle();
        expect(act.mock.calls.map(([who]) => who)).not.toContain("omar");
        sync.stop();
    });

    const answered = () => Promise.resolve({ relationship: "none", error: "" });
    const offline = () => Promise.reject(new Error("not connected"));

    it("drops a choice that did not get through once another tab has had the later word", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const other = setup();
        const { state, act, blocks, refresh, sync } = setup();
        blocks.blackList("omar");
        await settle();
        act.mockImplementationOnce(offline);
        blocks.cancelBlackList("omar");
        await settle();
        other.blocks.blackList("omar");
        await settle();
        state.set(ready(["omar"]));
        await settle();
        // The list it had was read before: a new one is asked for, and that one is followed
        expect(refresh).toHaveBeenCalled();
        state.set(ready(["omar"]));
        await settle();
        expect(act.mock.calls.map(([, action]) => action)).toEqual(["block_requests", "unblock_requests"]);
        expect(blocks.isBlackListed("omar")).toBe(true);
        sync.stop();
        other.sync.stop();
    });

    it("follows the list when another tab chose again while the answer was on its way", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const other = setup();
        let answer: () => void = () => {};
        const { state, act, blocks, sync } = setup();
        act.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve({ relationship: "none", error: "" });
                })
        );
        blocks.blackList("omar");
        other.blocks.blackList("omar");
        other.blocks.cancelBlackList("omar");
        await settle();
        answer();
        await settle();
        state.set(ready([]));
        await settle();
        expect(blocks.isBlackListed("omar")).toBe(false);
        sync.stop();
        other.sync.stop();
    });

    it("still owes a newer Block from another tab when the answer is for an older one that says the same", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        let answer: () => void = () => {};
        const first = setup();
        first.act.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve({ relationship: "none", error: "" });
                })
        );
        const other = setup(vi.fn(offline));
        first.blocks.blackList("omar");
        other.blocks.blackList("omar");
        await settle();
        // That tab closes before its Block gets through, then the older answer arrives
        other.sync.stop();
        answer();
        await settle();
        first.sync.stop();
        const next = setup();
        await settle();
        expect(next.act.mock.calls).toEqual([["omar", "block_requests"]]);
        next.sync.stop();
    });

    it("still owes it when the two tabs were given the same count for their choices", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const clock = vi.spyOn(Date, "now").mockReturnValue(2_000_000);
        let answer: () => void = () => {};
        const first = setup();
        first.act.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve({ relationship: "none", error: "" });
                })
        );
        const other = setup(vi.fn(offline));
        first.blocks.blackList("omar");
        // Both tabs read the last count before either had written its own
        localStorage.removeItem("requestBlocksSeq");
        other.blocks.blackList("omar");
        await settle();
        other.sync.stop();
        answer();
        await settle();
        first.sync.stop();
        const next = setup();
        await settle();
        expect(next.act.mock.calls).toEqual([["omar", "block_requests"]]);
        next.sync.stop();
        clock.mockRestore();
    });

    it("sends a Block chosen again while the first was on its way, after what was chosen in between", async () => {
        const { act, blocks, sync } = setup();
        blocks.blackList("@omar:chat");
        await settle();
        let answer: () => void = () => {};
        act.mockImplementation(answered);
        act.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve({ relationship: "none", error: "" });
                })
        );
        blocks.blackList("omar");
        blocks.cancelBlackList("@omar:chat");
        blocks.cancelBlackList("omar");
        blocks.blackList("omar");
        answer();
        await settle();
        await settle();
        expect(act.mock.calls.slice(-2)).toEqual([
            ["@omar:chat", "unblock_requests"],
            ["omar", "block_requests"],
        ]);
        sync.stop();
    });

    it("keeps a choice under the account that made it when another tab signs in as someone else", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { act, blocks, sync } = setup();
        act.mockImplementation(offline);
        localStorage.setItem("localUser", JSON.stringify({ uuid: "someone-else" }));
        blocks.blackList("omar");
        await settle();
        sync.stop();
        expect(Object.keys(localStorage).filter((key) => key.startsWith("unsentRequestBlocks:"))).toEqual([
            "unsentRequestBlocks:me",
        ]);
    });

    it("still sends a Block that could not be sent for more than a day, and keeps it", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000_000_000);
        const { state, act, blocks, sync } = setup();
        state.set(ready([]));
        act.mockImplementationOnce(offline);
        blocks.blackList("omar");
        await settle();
        now.mockReturnValue(1_000_000_000_000 + 25 * 60 * 60 * 1000);
        state.set(ready([]));
        await settle();
        await settle();
        expect(act.mock.calls).toEqual([
            ["omar", "block_requests"],
            ["omar", "block_requests"],
        ]);
        expect(blocks.isBlackListed("omar")).toBe(true);
        now.mockRestore();
        sync.stop();
    });

    it("never lifts a new Block in one tab because another tab sent it first", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const tabs = [setup(), setup()];
        let lifted = 0;
        const watching = tabs.map(({ state, blocks }) => {
            state.set(ready([]));
            return blocks.onUnBlockStream.subscribe(() => (lifted += 1));
        });
        for (const { blocks } of tabs) blocks.blackList("omar");
        await settle();
        await settle();
        expect(lifted).toBe(0);
        expect(tabs.map(({ blocks }) => blocks.isBlackListed("omar"))).toEqual([true, true]);
        for (const subscription of watching) subscription.unsubscribe();
        for (const { sync } of tabs) sync.stop();
    });

    it("sends a Block days later, which an unblock is not", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const first = setup();
        first.act.mockRejectedValue(new Error("not connected"));
        first.blocks.blackList("omar");
        await settle();
        first.sync.stop();

        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3 * 24 * 60 * 60 * 1000);
        const next = setup();
        await settle();
        expect(next.act.mock.calls).toEqual([["omar", "block_requests"]]);
        expect(next.blocks.isBlackListed("omar")).toBe(true);
        next.sync.stop();
        clock.mockRestore();
    });

    it("keeps only what Orbit has still to be told once the account signs out", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { act, blocks, sync } = setup();
        blocks.blackList("lina");
        await settle();
        act.mockImplementation(offline);
        blocks.blackList("omar");
        await settle();
        sync.stop();

        forgetSentRequestBlocks("me");
        expect(Object.keys(JSON.parse(localStorage.getItem("unsentRequestBlocks:me") ?? "{}"))).toEqual(["omar"]);
        localStorage.clear();
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const later = setup();
        later.blocks.blackList("lina");
        await settle();
        later.sync.stop();
        forgetSentRequestBlocks("me");
        expect(localStorage.getItem("unsentRequestBlocks:me")).toBeNull();
    });

    it("does not send an old unblock from one tab after another tab signed out", async () => {
        vi.useFakeTimers();
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const first = setup();
        first.act.mockImplementationOnce(offline);
        first.blocks.blackList("omar");
        await vi.advanceTimersByTimeAsync(5_000);
        first.act.mockImplementationOnce(offline);
        first.blocks.cancelBlackList("omar");
        await vi.advanceTimersByTimeAsync(0);
        const second = setup();
        second.blocks.blackList("omar");
        await vi.advanceTimersByTimeAsync(0);
        forgetSentRequestBlocks("me");
        const before = first.act.mock.calls.length;
        await vi.advanceTimersByTimeAsync(600_000);
        expect(first.act.mock.calls).toHaveLength(before);
        // And it shows what Orbit says now, not its own dropped unblock
        first.state.set(ready(["omar"]));
        expect(first.blocks.isBlackListed("omar")).toBe(true);
        first.sync.stop();
        second.sync.stop();
        vi.useRealTimers();
    });

    it("keeps nothing of a Block that Orbit answers while the account is signing out", async () => {
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        let answer = () => {};
        const { act, blocks, sync } = setup();
        act.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve({ relationship: "none", error: "" });
                })
        );
        blocks.blackList("omar");
        await settle();
        forgetSentRequestBlocks("me");
        answer();
        await settle();
        expect(localStorage.getItem("unsentRequestBlocks:me")).toBeNull();
        sync.stop();
    });

    it("sends nothing more once it is stopped", async () => {
        const { act, blocks, sync } = setup();
        blocks.blackList("omar");
        blocks.blackList("lina");
        sync.stop();
        await settle();
        await settle();
        expect(act.mock.calls.map(([who]) => who)).toEqual(["omar"]);
    });

    /**
     * Orbit as it keeps the everyday Block: both names are Omar. One browser's choices go by its count, and one heard before
     * changes nothing; an unblock lifts a Block of its own browser alone, or one stored before the list its maker had was read;
     * and a Block is refused only for a later lift.
     */
    function orbit() {
        type Row = { block: boolean; at: number; device?: string; writtenAt: number };
        const omar = { blocked: false, row: undefined as Row | undefined, counts: {} as Record<string, number> };
        const away = new Set<string>();
        const said: Array<{ who: string; action: string; from?: ChoiceFrom }> = [];
        const act = (who: string, action: string, chosenAt = Date.now(), from: ChoiceFrom = {}) => {
            said.push({ who, action, from });
            if (away.has(`${who} ${action}`)) return Promise.reject(new Error("not connected"));
            const block = action === "block_requests";
            const { row } = omar;
            const heard = from.device === undefined ? undefined : omar.counts[from.device];
            if (heard !== undefined && from.seq !== undefined && from.seq <= heard) {
                return Promise.resolve({ relationship: "none", error: row?.block === block ? "" : "superseded" });
            }
            if (row && row.block !== block && (from.device === undefined || row.device !== from.device)) {
                const stands = block ? !(chosenAt < row.at) : from.seen !== undefined && row.writtenAt < from.seen;
                if (!stands) return Promise.resolve({ relationship: "", error: "superseded" });
            }
            const same = row?.block === block ? row : undefined;
            const at = !block && from.seen !== undefined ? Math.min(from.seen, chosenAt) : chosenAt;
            if (from.device !== undefined && from.seq !== undefined) omar.counts[from.device] = from.seq;
            omar.row = {
                block,
                at: Math.max(at, same?.at ?? 0),
                device: !same || same.device === from.device ? from.device : undefined,
                writtenAt: Date.now(),
            };
            omar.blocked = block;
            return Promise.resolve({ relationship: "none", error: "" });
        };
        let lost = false;
        /** `road`: how much later than it was made a choice looks when it arrives. */
        const tab = ({ road = 0 } = {}) => {
            const state = writable<FriendsState>({ status: "signedOut" });
            const blocks = new BlackListManager();
            const over = async (who: string, action: string, chosenAt?: number, from?: ChoiceFrom) => {
                const answer = await act(who, action, chosenAt === undefined ? undefined : chosenAt + road, from);
                if (lost) throw new Error("not connected");
                return answer;
            };
            const sync = startRequestBlockSync({ subscribe: state.subscribe, act: over, refresh: vi.fn() }, blocks);
            const list = () => state.set(ready(omar.blocked ? ["omar"] : [], Date.now()));
            const loseAnswers = (now: boolean) => {
                lost = now;
            };
            return { state, blocks, sync, list, loseAnswers };
        };
        return { omar, away, said, tab };
    }

    it("says the same place on every try, and the list it chose from, not a later one", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { omar, away, said, tab } = orbit();
        // Blocked on another device, and this page's list says so
        omar.row = { block: true, at: 500_000, device: "phone", writtenAt: 500_000 };
        omar.blocked = true;
        const one = tab();
        one.list();
        vi.setSystemTime(2_000_000);
        away.add("omar unblock_requests");
        one.blocks.cancelBlackList("omar");
        await settle();
        // Blocked again on the phone before this gets through
        vi.setSystemTime(3_000_000);
        omar.row = { block: true, at: 3_000_000, device: "phone", writtenAt: 3_000_000 };
        away.clear();
        vi.setSystemTime(4_000_000);
        one.list();
        await settle();
        const tries = said.filter((call) => call.action === "unblock_requests").map((call) => call.from);
        expect(tries.length).toBeGreaterThan(1);
        expect(new Set(tries.map((from) => JSON.stringify(from))).size).toBe(1);
        expect(tries[0]).toEqual({ device: expect.any(String), seq: 2_000_000, seen: 1_000_000 });
        expect(omar.blocked).toBe(true);
        one.list();
        await settle();
        expect(one.blocks.isBlackListed("omar")).toBe(true);
        // Chosen again, having seen it: it goes
        vi.setSystemTime(5_000_000);
        one.blocks.cancelBlackList("omar");
        await settle();
        expect(omar.blocked).toBe(false);
        one.sync.stop();
        vi.useRealTimers();
    });

    it("does not put a Block back that another device lifted when its answer was lost", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { omar, said, tab } = orbit();
        const one = tab();
        one.list();
        one.loseAnswers(true);
        one.blocks.blackList("omar");
        await settle();
        expect(omar.blocked).toBe(true);
        // Seen and lifted on the phone right after
        omar.row = { block: false, at: 1_000_050, device: "phone", writtenAt: 1_000_050 };
        omar.blocked = false;
        one.sync.stop();
        // The next page sends it again, over a slower road
        one.loseAnswers(false);
        vi.setSystemTime(1_000_400);
        const next = tab({ road: 400 });
        next.list();
        await settle();
        await settle();
        expect(said.filter((call) => call.action === "block_requests").length).toBeGreaterThan(1);
        expect(omar.blocked).toBe(false);
        next.list();
        await settle();
        expect(next.blocks.isBlackListed("omar")).toBe(false);
        next.sync.stop();
        vi.useRealTimers();
    });

    it.each([
        ["@omar:chat", "omar"],
        ["omar", "@omar:chat"],
    ])(
        "keeps a Block made in one tab as %s from an older unblock that another tab, as %s, sends late",
        async (lifted, blocked) => {
            vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
            localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
            const { omar, away, tab } = orbit();
            const one = tab();
            const other = tab();
            one.blocks.blackList(lifted);
            await settle();
            vi.setSystemTime(2_000_000);
            away.add(`${lifted} unblock_requests`);
            one.blocks.cancelBlackList(lifted);
            await settle();
            vi.setSystemTime(3_000_000);
            other.blocks.blackList(blocked);
            await settle();
            away.clear();
            one.list();
            await settle();
            one.list();
            await settle();
            expect(omar.blocked).toBe(true);
            expect(one.blocks.isBlackListed("omar")).toBe(true);
            one.sync.stop();
            other.sync.stop();
            vi.useRealTimers();
        }
    );

    it.each([
        ["@omar:chat", "omar"],
        ["omar", "@omar:chat"],
    ])(
        "keeps an unblock made in one tab as %s from an older Block that another tab, as %s, sends late",
        async (blocked, lifted) => {
            vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
            localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
            const { omar, away, tab } = orbit();
            const one = tab();
            const other = tab();
            away.add(`${blocked} block_requests`);
            one.blocks.blackList(blocked);
            await settle();
            vi.setSystemTime(2_000_000);
            other.blocks.blackList(lifted);
            other.blocks.cancelBlackList(lifted);
            await settle();
            await settle();
            away.clear();
            one.list();
            await settle();
            one.list();
            await settle();
            expect(omar.blocked).toBe(false);
            expect(one.blocks.isBlackListed("omar")).toBe(false);
            expect(one.blocks.isBlackListed("@omar:chat")).toBe(false);
            one.sync.stop();
            other.sync.stop();
            vi.useRealTimers();
        }
    );

    it("says when each choice was made, the same after a reload, and 0 for an old chat Block it has no note of", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const act = vi.fn().mockRejectedValue(new Error("not connected"));
        const start = () =>
            startRequestBlockSync(
                { subscribe: writable<FriendsState>({ status: "signedOut" }).subscribe, act, refresh: vi.fn() },
                new BlackListManager()
            );
        const first = start();
        const ignored = writable<string[]>(["@lina:chat"]);
        first.watchChatBlocks(ignored);
        await settle();
        vi.setSystemTime(2_000_000);
        ignored.set(["@lina:chat", "@omar:chat"]);
        await settle();
        first.stop();

        vi.setSystemTime(3_000_000);
        act.mockClear();
        act.mockResolvedValue({ relationship: "none", error: "" });
        const second = start();
        second.watchChatBlocks(writable(["@lina:chat", "@omar:chat"]));
        await settle();
        await settle();
        expect(act.mock.calls.map((call) => call.slice(0, 3))).toEqual([
            ["@lina:chat", "block_requests", 0],
            ["@omar:chat", "block_requests", 2_000_000],
        ]);
        // The one with no note has no place among the others either; the other keeps the one it was given
        expect(act.mock.calls.map((call) => call[3])).toEqual([
            undefined,
            { device: expect.any(String), seq: 2_000_000 },
        ]);
        second.stop();
        vi.useRealTimers();
    });

    it("dates a Block made in a chat that had no Blocks yet, so it holds after an earlier unblock", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { omar, tab } = orbit();
        const earlier = tab();
        earlier.blocks.blackList("omar");
        await settle();
        earlier.blocks.cancelBlackList("omar");
        await settle();
        earlier.sync.stop();

        vi.setSystemTime(2_000_000);
        const { sync } = tab();
        let online = false;
        const ignored = writable<string[]>([]);
        sync.watchChatBlocks(ignored, () => online);
        online = true;
        ignored.set([]);
        ignored.set(["@omar:chat"]);
        await settle();
        expect(omar.blocked).toBe(true);
        sync.stop();
        vi.useRealTimers();
    });

    it("keeps when a chat Block was made over a sign-out, if Orbit was not told of it", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
        localStorage.setItem("localUser", JSON.stringify({ uuid: "me" }));
        const { omar, away, tab } = orbit();
        const one = tab();
        const ignored = writable<string[]>([]);
        one.sync.watchChatBlocks(ignored, () => true);
        one.blocks.blackList("omar");
        await settle();
        one.blocks.cancelBlackList("omar");
        await settle();
        vi.setSystemTime(2_000_000);
        away.add("@omar:chat block_requests");
        ignored.set(["@omar:chat"]);
        await settle();
        one.sync.stop();
        forgetSentRequestBlocks("me");

        away.clear();
        vi.setSystemTime(3_000_000);
        const next = tab();
        next.sync.watchChatBlocks(writable(["@omar:chat"]), () => true);
        await settle();
        await settle();
        expect(omar.blocked).toBe(true);
        // Orbit has it now: nothing about them stays on the device after the next sign-out
        forgetSentRequestBlocks("me");
        expect(localStorage.getItem("unsentRequestBlocks:me")).toBeNull();
        next.sync.stop();
        vi.useRealTimers();
    });
});
