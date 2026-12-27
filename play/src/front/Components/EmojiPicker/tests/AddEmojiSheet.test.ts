import { readable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import AddEmojiSheet from "../AddEmojiSheet.svelte";
import { addUniverseEmoji, CustomEmojiError, universeEmojis } from "../customEmoji";

vi.mock("../../../../i18n/i18n-svelte", () => {
    // Each sentence reads as its own name, such as "add.fullRemove"
    const words = (path: string): unknown =>
        new Proxy(() => path, { get: (_target, key) => words(path ? `${path}.${String(key)}` : String(key)) });
    return { default: readable(words("")) };
});
vi.mock("../customEmoji", async (original) => ({
    ...(await original<object>()),
    addUniverseEmoji: vi.fn(),
}));

const emoji = (canRemove: boolean) => ({
    id: "k1",
    name: "karak",
    url: "blob:k",
    animated: false,
    addedByName: null,
    canRemove,
});

/** What the sheet says when adding is refused with `code`. */
async function refused(code: string, canRemove = false): Promise<string> {
    vi.mocked(addUniverseEmoji).mockRejectedValue(new CustomEmojiError(code));
    universeEmojis.set({ universeId: "u1", universeName: "Here", canAdd: true, emojis: [emoji(canRemove)] });
    URL.createObjectURL = () => "blob:preview";
    URL.revokeObjectURL = () => {};
    const target = document.createElement("div");
    const sheet = new AddEmojiSheet({
        target,
        props: { universeName: "Here", onAdded: () => {}, onCancel: () => {} },
    });
    const picture = target.querySelector<HTMLInputElement>('[data-testid="addEmojiPicture"]') as HTMLInputElement;
    Object.defineProperty(picture, "files", { value: [new File(["x"], "tea.png", { type: "image/png" })] });
    picture.dispatchEvent(new Event("change"));
    target.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
    const said = target.querySelector('[role="alert"]')?.textContent ?? "";
    sheet.$destroy();
    return said;
}

describe("the add emoji sheet, refused", () => {
    afterEach(() => universeEmojis.set(undefined));

    it("says to wait a minute after too many at once", async () => {
        expect(await refused("too_many")).toBe("chat.emojiPicker.add.tooMany");
    });

    it("sends someone who cannot remove any to an admin when it is full", async () => {
        expect(await refused("full")).toBe("chat.emojiPicker.add.full");
    });

    it("tells someone who may remove any of them to remove one", async () => {
        expect(await refused("full", true)).toBe("chat.emojiPicker.add.fullRemove");
    });
});
