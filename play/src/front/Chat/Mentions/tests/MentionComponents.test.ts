import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable, writable } from "svelte/store";

vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    return {
        default: readable({
            chat: {
                mentions: {
                    listLabel: () => "People you can mention",
                    botSubline: () => "Hears you when you @ it",
                    notRead: ({ bot }: { bot: string }) => `${bot} didn't read this. Start with @${bot} to ask it.`,
                    ask: ({ bot }: { bot: string }) => `Ask ${bot}`,
                    gotIt: () => "Got it",
                    notTheBot: () => "Not the bot",
                },
            },
        }),
    };
});

import MentionList from "../MentionList.svelte";
import NotReadNote from "../NotReadNote.svelte";
import BotMentionTip from "../BotMentionTip.svelte";
import type { MentionCandidate } from "../Mentions";

const candidates: MentionCandidate[] = [
    { id: "bot_1", name: "Salma", isBot: true },
    { id: "p_2", name: "Khalid", isBot: false },
];

describe("the @ list", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    it("lists bots and people alike, with the bot's line and the person's line, and no Bot label", async () => {
        const onPick = vi.fn();
        shown = new MentionList({
            target,
            props: { candidates, onPick, heading: "In your bubble", personSubline: "Nearby" },
        });
        await tick();
        const rows = target.querySelectorAll("[data-testid=mentionOption]");
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain("Salma");
        expect(rows[0].textContent).toContain("Hears you when you @ it");
        expect(rows[1].textContent).toContain("Khalid");
        expect(rows[1].textContent).toContain("Nearby");
        expect(target.textContent).not.toMatch(/\bBot\b/);
        expect(target.querySelector("[data-testid=mentionListHeading]")?.textContent).toBe("In your bubble");
    });

    it("says so under a person who has the bot's name", async () => {
        const twins: MentionCandidate[] = [
            { id: "bot_1", name: "Salma", isBot: true },
            { id: "p_9", name: "Salma", isBot: false },
        ];
        shown = new MentionList({ target, props: { candidates: twins, onPick: vi.fn(), personSubline: "Nearby" } });
        await tick();
        const rows = target.querySelectorAll("[data-testid=mentionOption]");
        expect(rows[0].textContent).toContain("Hears you when you @ it");
        expect(rows[1].textContent).toContain("Not the bot");
    });

    it("marks the highlighted row and picks the one tapped", async () => {
        const onPick = vi.fn();
        shown = new MentionList({ target, props: { candidates, onPick, active: 1 } });
        await tick();
        const rows = target.querySelectorAll<HTMLElement>("[data-testid=mentionOption]");
        expect(rows[0].getAttribute("aria-selected")).toBe("false");
        expect(rows[1].getAttribute("aria-selected")).toBe("true");
        rows[1].click();
        expect(onPick).toHaveBeenCalledWith(candidates[1]);
    });

    it("keeps the focus in the box when a row is pressed", async () => {
        shown = new MentionList({ target, props: { candidates, onPick: vi.fn() } });
        await tick();
        const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        target.querySelector("[data-testid=mentionOption]")?.dispatchEvent(press);
        expect(press.defaultPrevented).toBe(true);
    });

    it("brings the highlighted row into view as the keys move it", async () => {
        // The test browser has no scrollIntoView: a stand-in for this test
        const scrolled = vi.fn();
        Object.defineProperty(Element.prototype, "scrollIntoView", {
            value: scrolled,
            configurable: true,
            writable: true,
        });
        shown = new MentionList({ target, props: { candidates, onPick: vi.fn(), active: 0 } });
        await tick();
        await tick();
        scrolled.mockClear();
        shown.$set({ active: 1 });
        await tick();
        await tick();
        expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
        expect(scrolled.mock.contexts[0]).toBe(target.querySelectorAll("[data-testid=mentionOption]")[1]);
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });

    it("says why when one more person was picked than a message can mention", async () => {
        shown = new MentionList({ target, props: { candidates, onPick: vi.fn(), note: "Up to 20 people" } });
        await tick();
        expect(target.querySelector("[data-testid=mentionListNote]")?.textContent).toBe("Up to 20 people");
    });

    it("shows nothing when nobody matches", async () => {
        shown = new MentionList({ target, props: { candidates: [], onPick: vi.fn() } });
        await tick();
        expect(target.querySelector("[data-testid=mentionList]")).toBeNull();
    });
});

describe("the note under a line a bot did not read", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    it("says the bot did not read it and how to ask, in the approved words, and offers Ask and Got it", async () => {
        const onAsk = vi.fn();
        const onDismiss = vi.fn();
        const notRead = writable({ bot: { id: "bot_1", name: "Salma" }, words: "hey Salma?", canAsk: true } as never);
        shown = new NotReadNote({ target, props: { notRead, onAsk, onDismiss } });
        await tick();
        const note = target.querySelector("[data-testid=botNotReadNote]");
        expect(note?.textContent).toContain("Salma didn't read this. Start with @Salma to ask it.");
        expect(note?.textContent).not.toContain("Only you see this");
        target.querySelector<HTMLButtonElement>("[data-testid=botNotReadAsk]")?.click();
        target.querySelector<HTMLButtonElement>("[data-testid=botNotReadDismiss]")?.click();
        expect(onAsk).toHaveBeenCalledTimes(1);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(note?.textContent).toContain("Ask Salma");
        expect(note?.textContent).toContain("Got it");
    });

    it("offers no Ask when the people in the bubble are not the ones the line was said to", async () => {
        const notRead = writable<unknown>({ bot: { id: "bot_1", name: "Salma" }, words: "x", canAsk: false });
        shown = new NotReadNote({ target, props: { notRead: notRead as never, onAsk: vi.fn(), onDismiss: vi.fn() } });
        await tick();
        expect(target.querySelector("[data-testid=botNotReadAsk]")).toBeNull();
        expect(target.querySelector("[data-testid=botNotReadDismiss]")).not.toBeNull();
    });

    it("is gone once dismissed", async () => {
        const notRead = writable<unknown>({ bot: { id: "bot_1", name: "Salma" }, words: "x", canAsk: true });
        shown = new NotReadNote({ target, props: { notRead: notRead as never, onAsk: vi.fn(), onDismiss: vi.fn() } });
        await tick();
        notRead.set(undefined);
        await tick();
        expect(target.querySelector("[data-testid=botNotReadNote]")).toBeNull();
    });
});

describe("the tip under 'joined the discussion'", () => {
    it("has the bot's @name as a button that mentions it", async () => {
        const target = document.createElement("div");
        document.body.appendChild(target);
        const onMention = vi.fn();
        const message = {
            content: readable({ body: "To talk to Salma, start with @Salma or reply to its message." }),
            botTip: { bot: { id: "bot_1", name: "Salma" } },
        };
        const tip = new BotMentionTip({ target, props: { message: message as never, onMention } });
        await tick();
        expect(target.textContent).toContain("To talk to Salma");
        target.querySelector<HTMLButtonElement>("[data-testid=botMentionTipButton]")?.click();
        expect(onMention).toHaveBeenCalledWith({ id: "bot_1", name: "Salma" });
        tip.$destroy();
        target.remove();
    });
});
