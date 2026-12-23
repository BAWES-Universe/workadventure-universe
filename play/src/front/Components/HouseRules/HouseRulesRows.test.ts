import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { HouseRules } from "@workadventure/messages";
import { createHouseRulesStore } from "../../Chat/Stores/HouseRulesStore";
import { houseRulesRows } from "./HouseRulesRows";

const rules: HouseRules = {
    roomName: "Library",
    worldName: "Bawes",
    universeName: "Nebula",
    setBy: "world",
    rings: "off",
    ringsMembersOf: "",
    friendRequests: "members",
    friendRequestsMembersOf: "Bawes",
    findByNameOff: false,
    hideRoomName: false,
    elsewhere: "friends",
};

describe("houseRulesRows", () => {
    it("lists the quiet room as pictured: invites, friend requests, then elsewhere", () => {
        expect(houseRulesRows(rules)).toEqual([
            { kind: "ringsOff" },
            { kind: "requestsMembers", name: "Bawes" },
            { kind: "elsewhere", world: "Bawes", from: "friends" },
        ]);
    });

    it("lists only the rules the place has", () => {
        expect(
            houseRulesRows({ ...rules, rings: "", friendRequests: "off", hideRoomName: true, elsewhere: "" })
        ).toEqual([{ kind: "requestsOff" }, { kind: "hideRoomName" }]);
    });

    it("puts the invite rule first, which the line at the top says", () => {
        expect(
            houseRulesRows({ ...rules, rings: "members", ringsMembersOf: "Nebula", findByNameOff: true })[0]
        ).toEqual({ kind: "ringsMembers", name: "Nebula" });
    });
});

describe("house rules store", () => {
    it("holds the rules of the room you are in, not of the one you left", async () => {
        const store = createHouseRulesStore();
        let answerFirst: (value: HouseRules) => void = () => undefined;
        const first = {
            queryHouseRules: () =>
                new Promise<HouseRules>((resolve) => {
                    answerFirst = resolve;
                }),
        };
        const second = { queryHouseRules: vi.fn(() => Promise.resolve(undefined)) };
        store.attach(first);
        store.detach(first);
        store.attach(second);
        answerFirst(rules);
        await Promise.resolve();
        expect(get(store)).toBeUndefined();

        store.attach({ queryHouseRules: () => Promise.resolve(rules) });
        await Promise.resolve();
        await Promise.resolve();
        expect(get(store)).toEqual(rules);
    });
});
