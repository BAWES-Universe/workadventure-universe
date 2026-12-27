import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";

const openBrickMind = vi.fn();
vi.mock("../../../Bricks/Templates/OpenBrick", () => ({
    openBrickMind: (...args: unknown[]) => openBrickMind(...args),
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { readBotKeyRefused, type BotKeyRefused } from "../../../Bots/BotKeyRefused";
import BotKeyRefusedCard from "../BotKeyRefusedCard.svelte";

const card = (over: Partial<BotKeyRefused> = {}): BotKeyRefused => ({
    kind: "reply",
    reason: "model_refused",
    provider: "OpenAI",
    model: "gpt-6.2-sol",
    wayOut: true,
    botId: "b-1",
    botName: "Nora",
    ...over,
});

describe("the key-refused card (8 Dec mock)", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.clearAllMocks();
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(value: BotKeyRefused, sentAt?: Date, deleted?: ReturnType<typeof writable<boolean>>) {
        shown = new BotKeyRefusedCard({
            target,
            props: { keyRefused: value, sentAt, ...(deleted ? { deleted } : {}) },
        });
        await tick();
    }
    const text = () => (target.textContent ?? "").replace(/\s+/g, " ").trim();
    const byId = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);

    it("says the model can't run a Brick, names the model, and offers both ways out", async () => {
        await show(card());
        expect(text()).toContain("Couldn't answer: this model can't run a Brick yet");
        expect(text()).toContain(
            "OpenAI turned this request down for gpt-6.2-sol on your key. Sending it again won't help."
        );
        expect(byId("botKeyRefusedPick")?.textContent?.trim()).toBe("Pick another model");
        expect(byId("botKeyRefusedUniverseAi")?.textContent?.trim()).toBe("Use Universe AI for this Brick");
        expect(text()).toContain("Sent only to you");
        expect(text()).not.toContain("once");
    });

    it.each(["reply", "notice"])("asks the owner to switch models when tools are unsupported (%s)", async (kind) => {
        const read = readBotKeyRefused(
            "@bot_b-1:matrix.example",
            {
                msgtype: "m.notice",
                "universe.key_refused": { kind, reason: "model_no_tools", wayOut: true },
            },
            "Nora"
        );
        expect(read).toBeDefined();
        await show(read as BotKeyRefused);
        expect(text()).toContain("This model can't use tools. Pick another model.");
        expect(byId("botKeyRefusedPick")).not.toBeNull();
        expect(openBrickMind).not.toHaveBeenCalled();
    });

    it("turns into the deleted-message line, with no reason and no buttons, when the notice is deleted", async () => {
        const deleted = writable(false);
        await show(card(), undefined, deleted);
        expect(byId("botKeyRefusedPick")).not.toBeNull();

        deleted.set(true);
        await tick();

        expect(byId("botKeyRefusedCard")).toBeNull();
        expect(byId("botKeyRefusedPick")).toBeNull();
        expect(byId("botKeyRefusedDeleted")).not.toBeNull();
        expect(text()).toContain("Message deleted");
    });

    it("opens the Brick's Mind on the press, never changes anything itself", async () => {
        await show(card());
        byId("botKeyRefusedPick")?.click();
        expect(openBrickMind).toHaveBeenLastCalledWith("b-1", "pick-model");
        byId("botKeyRefusedUniverseAi")?.click();
        expect(openBrickMind).toHaveBeenLastCalledWith("b-1", "universe-ai");
    });

    it.each([
        ["key_turned_down", "Your key was turned down. Add it again, or use Universe AI.", true],
        [
            "request_blocked",
            "OpenAI blocked this request. If it keeps happening, check your key or pick another model.",
            true,
        ],
        ["out_of_credit", "Your OpenAI account is out of credit.", true],
        ["model_not_found", "OpenAI doesn't have this model for your key. Pick another.", true],
        ["busy", "OpenAI is busy. Try again in a minute.", false],
        ["cut_off", "The reply was cut off. Send it again, or ask for a shorter answer.", false],
    ] as const)("%s: the fixed line, and buttons only when there is a way out", async (reason, line, wayOut) => {
        await show(card({ reason, wayOut }));
        expect(text()).toContain("Couldn't answer");
        expect(text()).toContain(line);
        expect(!!byId("botKeyRefusedPick")).toBe(wayOut);
        expect(!!byId("botKeyRefusedUniverseAi")).toBe(wayOut);
    });

    it("the notice: titled with the key's provider, tells once, same two buttons", async () => {
        await show(card({ kind: "notice" }));
        expect(text()).toContain("Your OpenAI key's model refused 3 replies");
        expect(text()).toContain(
            "Your Brick tried to answer on gpt-6.2-sol and OpenAI turned each one down. Pick another model, or let this Brick use Universe AI. Nothing moves unless you press."
        );
        expect(text()).toContain("Sent only to you · once");
        expect(byId("botKeyRefusedPick")).not.toBeNull();
    });

    it("names no one when the provider is unknown", async () => {
        await show(card({ provider: "", model: "", reason: "model_not_found" }));
        expect(text()).toContain("Your AI provider doesn't have this model for your key. Pick another.");
    });

    it("leaves the model out of the sentence when none is shown", async () => {
        await show(card({ model: "" }));
        expect(text()).toContain("OpenAI turned this request down on your key. Sending it again won't help.");
        shown?.$destroy();
        await show(card({ kind: "notice", model: "" }));
        expect(text()).toContain("Your Brick tried to answer and OpenAI turned each one down.");
    });

    it("keeps only the reason on a card from days ago: the key may be fixed by now", async () => {
        await show(card(), new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));
        expect(text()).toContain("Couldn't answer: this model can't run a Brick yet");
        expect(byId("botKeyRefusedPick")).toBeNull();
        expect(byId("botKeyRefusedUniverseAi")).toBeNull();
        shown?.$destroy();
        await show(card(), new Date(Date.now() - 60_000));
        expect(byId("botKeyRefusedPick")).not.toBeNull();
    });

    it("takes the buttons off a card that stays open past its day, and a press after it does nothing", async () => {
        vi.useFakeTimers();
        try {
            const sentAt = new Date(Date.now() - (24 * 60 * 60 * 1000 - 60_000));
            await show(card(), sentAt);
            expect(byId("botKeyRefusedPick")).not.toBeNull();
            // The day ends while the card is on the screen
            await vi.advanceTimersByTimeAsync(2 * 60_000);
            await tick();
            expect(byId("botKeyRefusedPick")).toBeNull();
            expect(byId("botKeyRefusedUniverseAi")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("checks the clock at the press too: a card whose day ended without the screen noticing opens nothing", async () => {
        vi.useFakeTimers();
        try {
            await show(card(), new Date(Date.now() - 60_000));
            const pick = byId("botKeyRefusedPick");
            expect(pick).not.toBeNull();
            // The clock jumps past the day (a sleeping laptop) and the timer has not run yet
            vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
            pick?.click();
            await tick();
            expect(openBrickMind).not.toHaveBeenCalled();
            expect(byId("botKeyRefusedPick")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('words a provider the bot server could not name its own way, never "Your Your AI provider"', async () => {
        const read = readBotKeyRefused(
            "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.bawes.net",
            {
                msgtype: "m.notice",
                "universe.key_refused": {
                    kind: "notice",
                    reason: "model_refused",
                    provider: "Your AI provider",
                    model: "",
                    wayOut: true,
                },
            },
            "Nora"
        );
        expect(read).toBeDefined();
        await show(read as BotKeyRefused);
        expect(text()).toContain("AI key's model refused 3 replies");
        expect(text()).not.toContain("Your Your");
        shown?.$destroy();
        await show({ ...(read as BotKeyRefused), kind: "reply", reason: "out_of_credit" });
        expect(text()).not.toContain("Your Your");
    });
});
