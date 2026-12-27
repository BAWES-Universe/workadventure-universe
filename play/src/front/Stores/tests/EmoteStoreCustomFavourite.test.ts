import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../Administration/AnalyticsClient", () => ({ analyticsClient: { launchEmote: vi.fn() } }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        getEmojiFavorite: () => new Map([[1, { emoji: ":karak:", name: "karak" }]]),
        setEmojiFavorite: () => {},
        getQuickPhrases: () => null,
        setQuickPhrases: () => {},
    },
}));

describe("a favourite that is a universe's own emoji", () => {
    it("is sent only where the universe has it", async () => {
        const { displayEmote, emoteStore } = await import("../EmoteStore");
        const { universeEmojis } = await import("../../Components/EmojiPicker/customEmoji");
        displayEmote(1, "keyboard");
        expect(get(emoteStore)).toBeNull();

        const karak = { id: "k1", name: "karak", url: "blob:k", animated: false, addedByName: null, canRemove: false };
        universeEmojis.set({ universeId: "u1", universeName: "Here", canAdd: false, emojis: [karak] });
        displayEmote(1, "keyboard");
        expect(get(emoteStore)?.emoji).toBe(":karak:");
    });
});
