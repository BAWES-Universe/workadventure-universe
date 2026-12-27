import { tick } from "svelte";
import { readable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import AddEmojiSheet from "../AddEmojiSheet.svelte";
import { addUniverseEmoji, CustomEmojiError, universeEmojis } from "../customEmoji";

vi.mock("../../../../i18n/i18n-svelte", () => {
    // Each sentence reads as its own name, such as "add.removeOwn"
    const words = (path: string): unknown =>
        new Proxy(() => path, { get: (_target, key) => words(path ? `${path}.${String(key)}` : String(key)) });
    return { default: readable(words("")) };
});
vi.mock("../customEmoji", async (original) => ({
    ...(await original<object>()),
    addUniverseEmoji: vi.fn(),
}));

const emoji = (canRemove: boolean, animated = false, name = "karak") => ({
    id: name,
    name,
    url: "blob:k",
    animated,
    addedByName: null,
    canRemove,
});

/** The sheet over a universe with these emojis, with a picture chosen. */
function opened(emojis: ReturnType<typeof emoji>[], limits = { maxStill: 50, maxAnimated: 50 }) {
    universeEmojis.set({ universeId: "u1", universeName: "Here", canAdd: true, limits, emojis });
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
    return {
        sheet,
        said: () => target.querySelector('[role="alert"]')?.textContent ?? "",
        save: () => target.querySelector<HTMLButtonElement>('[data-testid="addEmojiSave"]') as HTMLButtonElement,
        submit: async () => {
            target.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
            await new Promise((resolve) => {
                setTimeout(resolve, 0);
            });
        },
    };
}

/** What the sheet says when adding is refused with `code`. */
async function refused(code: string): Promise<string> {
    vi.mocked(addUniverseEmoji).mockRejectedValue(new CustomEmojiError(code));
    const { sheet, said, submit } = opened([emoji(false)]);
    await submit();
    const words = said();
    sheet.$destroy();
    return words;
}

const add = "chat.emojiPicker.add";

describe("the add emoji sheet", () => {
    afterEach(() => {
        universeEmojis.set(undefined);
        vi.mocked(addUniverseEmoji).mockReset();
    });

    it("says to wait a minute after too many at once", async () => {
        expect(await refused("too_many")).toBe(`${add}.tooMany`);
    });

    it.each([
        ["an admin", [true, true], "removeOne"],
        ["a member who added one", [true, false], "removeOwn"],
        ["a member who added none", [false, false], "askAdmin"],
    ])("says there is no room, and does not let %s press Add", async (_who, removable, toDo) => {
        const { sheet, said, save, submit } = opened(
            [emoji(removable[0], false, "tea"), emoji(removable[1], true, "dance")],
            { maxStill: 1, maxAnimated: 1 }
        );
        await tick();

        expect(said()).toBe(`${add}.noRoomAll ${add}.${toDo}`);
        expect(save().disabled).toBe(true);
        await submit();
        expect(addUniverseEmoji).not.toHaveBeenCalled();
        sheet.$destroy();
    });

    it("names the kind that had no room for the picture, and counts only that kind as theirs to remove", async () => {
        vi.mocked(addUniverseEmoji).mockRejectedValue(new CustomEmojiError("full"));
        // Their one is still, and it is the moving ones that are full
        const { sheet, said, save, submit } = opened([emoji(true, false, "tea"), emoji(false, true, "dance")], {
            maxStill: 2,
            maxAnimated: 1,
        });
        await tick();
        expect(save().disabled).toBe(false);

        await submit();

        expect(said()).toBe(`${add}.noRoomMoving ${add}.askAdmin`);
        expect(save().disabled).toBe(true);
        sheet.$destroy();
    });
});
