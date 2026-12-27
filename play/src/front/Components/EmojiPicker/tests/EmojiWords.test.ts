import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import EmojiWords from "../EmojiWords.svelte";
import { closeEmojiCard } from "../emojiCard";
import { universeEmojis } from "../customEmoji";

vi.mock("svelte", async () => {
    // eslint-disable-next-line svelte/no-svelte-internal
    const internal = await import("svelte/internal");
    return { onMount: internal.onMount, tick: internal.tick };
});

const card = () => document.querySelector('[data-testid="emojiCard"]');
const press = (on: EventTarget, key: string) =>
    on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

describe("a universe's own emoji in the words under a picture or a file", () => {
    afterEach(() => {
        closeEmojiCard();
        universeEmojis.set(undefined);
        document.body.innerHTML = "";
    });

    it.each(["Enter", " "])("can be reached by keyboard and opened with %j, as in a message", async (key) => {
        const party = { id: "p", name: "party", url: "blob:party", animated: false, addedByName: null };
        universeEmojis.set({
            universeId: "u1",
            universeName: "BAWES",
            canAdd: false,
            emojis: [{ ...party, canRemove: false }],
        });
        const target = document.body.appendChild(document.createElement("div"));
        const words = new EmojiWords({
            target,
            props: { content: { body: "tea :party:", universeEmoji: true } as never, words: "tea :party:" },
        });
        const emoji = target.querySelector<HTMLImageElement>("img.custom-emoji") as HTMLImageElement;

        expect(emoji.tabIndex).toBe(0);
        expect(emoji.getAttribute("role")).toBe("button");
        expect(emoji.alt).toBe(":party:");
        emoji.focus();
        press(emoji, key);
        await tick();
        expect(card()?.textContent).toContain(":party:");

        press(window, "Escape");
        expect(card()).toBeNull();
        expect(document.activeElement).toBe(emoji);
        words.$destroy();
    });
});
