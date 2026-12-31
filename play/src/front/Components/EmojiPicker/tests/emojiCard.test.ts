import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { closeEmojiCard, emojiCards } from "../emojiCard";
import { universeEmojis } from "../customEmoji";
import { drawCustomEmojis, onlyEmojis } from "../customEmojiHtml";

const orbit = vi.hoisted(() => ({ canOpenOrbit: vi.fn(() => true), openOrbitPage: vi.fn() }));
vi.mock("../../../external-modules/admin-api/index", () => orbit);
vi.mock("../standardEmoji", async (original) => ({
    ...(await original<object>()),
    loadEmojiNames: () => Promise.resolve(),
}));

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

const hint = () => document.querySelector('[data-testid="emojiHint"]');
const mouse = (element: Element, type: string) =>
    element.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType: "mouse" }));

describe("an emoji in a message, as Discord has it", () => {
    afterEach(() => {
        closeEmojiCard();
        universeEmojis.set(undefined);
        orbit.canOpenOrbit.mockReturnValue(true);
        orbit.openOrbitPage.mockClear();
        document.body.innerHTML = "";
        vi.useRealTimers();
    });

    const mine = () =>
        universeEmojis.set({
            universeId: "u1",
            universeName: "BAWES",
            canAdd: false,
            emojis: [],
            memberOf: [{ id: "u1", name: "BAWES" }],
        });

    it("shows its name to a mouse resting on it, until the mouse leaves", async () => {
        vi.useFakeTimers();
        const { emoji } = words(content({ universeEmoji: true }));
        mouse(emoji, "pointerover");
        expect(hint()).toBeNull();
        await vi.advanceTimersByTimeAsync(300);
        expect(hint()?.textContent).toContain(":party:");
        mouse(emoji, "pointerout");
        expect(hint()).toBeNull();
    });

    it("opens a card for a standard one too", async () => {
        const node = document.body.appendChild(document.createElement("div"));
        node.innerHTML = drawCustomEmojis("<p>tea \u{1F600} \u00A9 <code>\u{1F600}</code></p>", () => undefined);
        emojiCards(node, content({}));
        // Not the one in code, and not the letter-like sign
        expect(node.querySelectorAll(".standard-emoji")).toHaveLength(1);
        (node.querySelector(".standard-emoji") as HTMLElement).click();
        await vi.waitFor(() => expect(card()).not.toBeNull());
        expect(card()?.textContent).toContain("\u{1F600}");
    });

    it("opens its universe in Orbit from the card", async () => {
        mine();
        const { emoji } = words(content({ universeEmoji: true }));
        emoji.click();
        await vi.waitFor(() => expect(card()?.querySelector("button")).not.toBeNull());
        card()?.querySelector("button")?.click();
        expect(orbit.openOrbitPage).toHaveBeenCalledWith("/admin/universes/u1");
        expect(card()).toBeNull();
    });

    it("only names the universe to someone who can't open Orbit", async () => {
        orbit.canOpenOrbit.mockReturnValue(false);
        mine();
        const { emoji } = words(content({ universeEmoji: true }));
        emoji.click();
        await vi.waitFor(() => expect(orbit.canOpenOrbit).toHaveBeenCalled());
        await tick();
        expect(card()?.textContent).toContain("BAWES");
        expect(card()?.querySelector("button")).toBeNull();
    });

    it("is large in a message of emojis alone", () => {
        const picture = (name: string) => (name === "party" ? "blob:party" : undefined);
        expect(onlyEmojis(":party: \u{1F600}&nbsp;\u2764\uFE0F<br>", picture)).toBe(true);
        expect(onlyEmojis("tea :party:", picture)).toBe(false);
        expect(onlyEmojis(":nothing:", picture)).toBe(false);
        expect(onlyEmojis("\u{1F600}".repeat(28), picture)).toBe(false);
        expect(onlyEmojis("", picture)).toBe(false);
    });
});
