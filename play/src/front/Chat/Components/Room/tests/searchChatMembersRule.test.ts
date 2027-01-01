import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        chatConnection: { searchChatUsers: () => Promise.resolve([{ id: "@sara:chat", name: "Sara" }]) },
        getCurrentGameScene: () => {
            throw new Error("No game scene yet");
        },
        tryGetCurrentGameScene: () => undefined,
    },
}));

import { searchChatMembersRule } from "../searchChatMembersRule";

describe("finding people to add to a chat", () => {
    it("searches by account before the map", async () => {
        const { searchWorldMembers } = searchChatMembersRule();
        expect(await searchWorldMembers("Sa")).toEqual([{ value: "@sara:chat", label: "Sara" }]);
    });
});
