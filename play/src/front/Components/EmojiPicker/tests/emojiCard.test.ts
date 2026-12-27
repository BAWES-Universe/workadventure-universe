import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { closeEmojiCard, emojiCards } from "../emojiCard";
import { universeEmojis } from "../customEmoji";
import { drawCustomEmojis } from "../customEmojiHtml";

// The list's words come from the server: nothing is asked for here
vi.mock("svelte", async () => {
    // eslint-disable-next-line svelte/no-svelte-internal
    const internal = await import("svelte/internal");
    return { onMount: internal.onMount, tick: internal.tick };
});

const content = (extra: Record<string, unknown>) => ({ body: "tea :party:", url: undefined, ...extra } as never);
const card = () => document.querySelector('[data-testid="emojiCard"]');

/** A message's words with :party: drawn in them, as the chat draws them. */
function words(message: never) {
    const node = document.body.appendChild(document.createElement("div"));
    node.innerHTML = drawCustomEmojis("<p>tea :party:</p>", () => "blob:party");
    const action = emojiCards(node, message);
    const emoji = node.querySelector<HTMLImageElement>("img.custom-emoji") as HTMLImageElement;
    return { node, emoji, action };
}

describe("tapping a universe's own emoji in a message", () => {
    afterEach(() => {
        closeEmojiCard();
        universeEmojis.set(undefined);
        document.body.innerHTML = "";
    });

    const list = (memberOf: { id: string; name: string }[]) => ({
        universeId: "u1",
        universeName: "BAWES",
        canAdd: false,
        emojis: [],
        memberOf,
    });

    it("shows it bigger with its name, and its universe's to a member", async () => {
        universeEmojis.set(list([{ id: "u2", name: "Tea House" }]));
        const { emoji } = words(content({ emoticons: { party: { mxc: "mxc://a/b", universeId: "u2" } } }));
        emoji.click();
        await tick();
        expect(card()?.querySelector("img")?.getAttribute("src")).toBe("blob:party");
        expect(card()?.textContent).toContain(":party:");
        expect(card()?.textContent).toContain("Tea House");
    });

    it("names no universe the person is not a member of, not even the one they are in", async () => {
        universeEmojis.set(list([]));
        const { emoji } = words(content({ universeEmoji: true }));
        emoji.click();
        await tick();
        expect(card()?.textContent).toContain(":party:");
        expect(card()?.textContent).not.toContain("BAWES");
    });

    it("closes on a second tap, on a tap elsewhere and on Escape", async () => {
        const { emoji } = words(content({}));
        emoji.click();
        await tick();
        expect(card()).not.toBeNull();
        emoji.click();
        expect(card()).toBeNull();

        emoji.click();
        await tick();
        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        expect(card()).toBeNull();

        emoji.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await tick();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(card()).toBeNull();
    });

    it("goes with its message", async () => {
        const { emoji, action } = words(content({}));
        emoji.click();
        await tick();
        action.destroy?.();
        expect(card()).toBeNull();
    });
});
