import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// The person's Apps are read through the real store: only Orbit's answer is made up
const getMyApps = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: { getMyApps } }));
vi.mock("../../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});

// The wording is the approved mock's (en-US), filled in the same way the app fills it.
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const en = (await import("../../../../../i18n/en-US/chat")).default as unknown as {
        botAsk: Record<string, string>;
        brick: { closeCard: string; apps: { control: { cardLink: string } } };
    };
    const botAsk = Object.fromEntries(
        Object.entries(en.botAsk).map(([key, text]) => [
            key,
            (values: Record<string, string | number> = {}) =>
                text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])),
        ])
    );
    const fill =
        (text: string) =>
        (values: Record<string, string | number> = {}) =>
            text.replace(/\{(\w+)(?::\w+)?\}/g, (_, name: string) => String(values[name]));
    const brick = {
        closeCard: () => en.brick.closeCard,
        apps: { control: { cardLink: fill(en.brick.apps.control.cardLink) } },
    };
    return { default: readable({ chat: { botAsk, brick } }), locale: readable("en-US") };
});

import type { BotAsk } from "../../../Bots/BotAsk";
import { i18nObject } from "../../../../../i18n/i18n-util";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { brickIdeasCard, brickNewJobCard, brickOfferCard, brickStartersCard } from "../../../Bricks/BrickHello";
import { guestKeepCard, guestStartersCard } from "../../../Bricks/GuestBrick";
import { forgetMyApps, loadMyApps } from "../../../Bricks/Apps/AppsStore";
import BotAskCard from "../BotAskCard.svelte";

const NOW = 1_000_000;
const ask = (over: Partial<BotAsk> = {}): BotAsk => ({
    id: "act_1",
    revision: 3,
    title: "Create a Linear issue",
    actsAs: "Sara's Linear",
    lines: [
        { label: "Team", text: "WEB" },
        { label: "Title", text: "Login button does nothing" },
        { label: "Description", text: "Tapping Log in on Safari does nothing at all" },
        { label: "Priority", text: "High" },
        { label: "Labels", text: "bug, login" },
    ],
    options: [
        { id: "approve", label: "Create issue" },
        { id: "approveAndRemember", label: "Create, and allow more WEB issues in this chat" },
        { id: "decline", label: "Don't create" },
    ],
    expiresAt: NOW + 600_000,
    waitMinutes: 10,
    ...over,
});

/** Draws the card. A pinned one is drawn as if a moment ago, so it takes taps: `justNow` draws it this instant. */
function drawCard(
    target: HTMLElement,
    props: { ask: BotAsk; botName: string } & Record<string, unknown>,
    justNow = false
) {
    const drawnAt = Date.now() - (justNow ? 0 : 1_000);
    const clock = vi.spyOn(Date, "now").mockReturnValue(drawnAt);
    const card = new BotAskCard({ target, props });
    clock.mockRestore();
    return card;
}

describe("the card a bot shows before it changes something", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;
    const onTap = vi.fn();

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.clearAllMocks();
        onTap.mockResolvedValue(true);
        forgetMyApps();
        getMyApps.mockResolvedValue({ apps: [], bricks: [] });
    });

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(value: BotAsk, props: Record<string, unknown> = {}, justNow = false) {
        shown = drawCard(target, { ask: value, botName: "Linear SH", now: NOW, onTap, ...props }, justNow);
        await tick();
    }
    const later = () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1_000);
    const text = () => target.textContent?.replace(/\s+/g, " ") ?? "";
    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const click = async (element: HTMLElement | null) => {
        element?.click();
        await tick();
    };

    it("says what will happen, whose account does it, and offers the three ways to answer", async () => {
        await show(ask(), { docked: true, position: { at: 1, total: 1 } });
        expect(text()).toContain("Linear SH needs your answer");
        expect(text()).toContain("Create a Linear issue");
        expect(text()).toContain("Uses Sara's Linear account");
        expect(text()).not.toContain("Only you see this");
        const options = [...target.querySelectorAll('[data-testid="botAskOption"]')];
        expect(options.map((option) => option.textContent?.trim())).toEqual([
            "Create issue",
            "Create, and allow more WEB issues in this chat",
            "Don't create",
        ]);
    });

    it("sends only the card and the option when Create issue is tapped", async () => {
        await show(ask(), { docked: true });
        await click(target.querySelector('[data-option="approve"]'));
        expect(onTap).toHaveBeenCalledTimes(1);
        expect(onTap.mock.calls[0][0].id).toBe("act_1");
        expect(onTap.mock.calls[0][1]).toEqual({ action: "decide", option: "approve" });
    });

    it("takes no tap for a moment after the pinned card changes to another one", async () => {
        vi.useFakeTimers();
        try {
            await show(ask(), { docked: true });
            const approve = () => click(target.querySelector('[data-option="approve"]'));
            shown?.$set({ ask: ask({ id: "act_2" }) });
            await tick();
            await approve();
            await vi.advanceTimersByTimeAsync(400);
            await approve();
            await click(byId("botAskClose"));
            expect(onTap).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
            expect(onTap.mock.calls[0][0].id).toBe("act_2");
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["on a phone", { compact: true }],
        ["on a computer", { compact: false }],
    ])("takes no tap for a moment when the pinned card has only just appeared, %s", async (_where, props) => {
        vi.useFakeTimers();
        try {
            await show(ask(), { docked: true, ...props }, true);
            const approve = () => click(target.querySelector('[data-option="approve"]'));
            await approve();
            await vi.advanceTimersByTimeAsync(400);
            await approve();
            await click(byId("botAskClose"));
            expect(onTap).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    const choices = {
        lines: [],
        options: [],
        question: {
            choices: [
                { id: "c1", label: "Sunday" },
                { id: "c2", label: "Monday" },
            ],
            multiple: false,
        },
    };

    describe.each([
        ["on a phone", true],
        ["on a computer", false],
    ])("a warning row on a question card, %s", (_where, compact) => {
        const rows: Array<[string, Partial<BotAsk>, Record<string, unknown>, string]> = [
            ["closes soon", {}, { now: NOW + 570_000 }, "botAskMoreTime"],
            ["another card closes soon", {}, { queuedClosingSoon: { at: 2, total: 2 } }, "botAskShowQueued"],
            ["nobody reviewed it", { notReviewed: true }, {}, "botAskNotReviewed"],
        ];

        it.each(rows)("sits above the choices: %s", async (_row, over, props, id) => {
            await show(ask({ ...choices, ...over }), { docked: true, compact, ...props });
            const choice = byId("botAskChoice")!;
            expect(byId(id)!.compareDocumentPosition(choice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        });

        it("sits above the choices: could not send", async () => {
            onTap.mockResolvedValue(false);
            await show(ask(choices), { docked: true, compact });
            await click(byId("botAskChoice"));
            await tick();
            const failed = byId("botAskSendFailed")!;
            expect(
                failed.compareDocumentPosition(byId("botAskChoice")!) & Node.DOCUMENT_POSITION_FOLLOWING
            ).toBeTruthy();
            // It has just appeared: the tap under it waits a moment
            await click(byId("botAskChoice"));
            expect(onTap).toHaveBeenCalledTimes(1);
            const clock = later();
            await click(byId("botAskChoice"));
            clock.mockRestore();
            expect(onTap).toHaveBeenCalledTimes(2);
        });
    });

    it.each([
        ["it closes soon", { now: NOW + 570_000 }],
        ["another card closes soon", { queuedClosingSoon: { at: 2, total: 2 } }],
    ] as const)("takes no tap for a moment when a warning appears: %s", async (_why, props) => {
        vi.useFakeTimers();
        try {
            await show(ask(), { docked: true });
            const approve = () => click(target.querySelector('[data-option="approve"]'));
            shown?.$set(props);
            await tick();
            await approve();
            await vi.advanceTimersByTimeAsync(400);
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    const soonAsk = ask({ expiresAt: NOW + 45_000 });
    const queued = { queuedClosingSoon: { at: 2, total: 2 } };
    const fromApp = ask({ app: { name: "Linear", botId: "bot1", serverId: "s1" } });
    it.each<[string, BotAsk, Record<string, unknown>, Record<string, unknown>]>([
        ["More time, once given", soonAsk, {}, { ask: ask({ revision: 4 }) }],
        ["the other card's warning", ask(), queued, { queuedClosingSoon: undefined }],
        ["nobody reviewed it", ask({ notReviewed: true }), {}, { ask: ask({ revision: 4 }) }],
        ["only you see this", ask({ private: true }), {}, { ask: ask({ revision: 4 }) }],
        ["the App link going", fromApp, { onOpenApp: () => undefined }, { onOpenApp: undefined }],
        ["the App link coming", fromApp, {}, { onOpenApp: () => undefined }],
        ["a third answer", ask(), {}, { ask: ask({ revision: 4, options: [ask().options[0], ask().options[2]] }) }],
    ])("takes no tap for a moment when a row leaves or comes: %s", async (_what, value, props, change) => {
        vi.useFakeTimers();
        try {
            await show(value, { docked: true, ...props });
            const approve = () => click(target.querySelector('[data-option="approve"]'));
            shown?.$set(change);
            await tick();
            await approve();
            await vi.advanceTimersByTimeAsync(400);
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("takes no tap for a moment when the could-not-send line leaves", async () => {
        vi.useFakeTimers();
        try {
            onTap.mockResolvedValueOnce(false);
            await show(ask(), { docked: true });
            const approve = () => click(target.querySelector('[data-option="approve"]'));
            await approve();
            await vi.advanceTimersByTimeAsync(600);
            expect(byId("botAskSendFailed")).not.toBeNull();
            shown?.$set({ ask: ask({ revision: 4 }) });
            await tick();
            expect(byId("botAskSendFailed")).toBeNull();
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(600);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["gains", {}, { sayYes: true }],
        ["loses", { sayYes: true }, {}],
    ] as const)('takes no tap for a moment when the pinned card %s "say yes"', async (_how, before, after) => {
        vi.useFakeTimers();
        try {
            await show(ask(before), { docked: true });
            const approve = () => click(target.querySelector('[data-option="approve"]'));
            shown?.$set({ ask: ask({ revision: 4, ...after }) });
            await tick();
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(600);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    describe("when something moves the pinned card's buttons", () => {
        // Where the card is on screen, where its buttons are inside it, and how far a tall card is scrolled
        let at = { card: 500, button: 100, scrolled: 0 };
        let resized: (() => void)[] = [];
        let watched: Element[] = [];

        beforeEach(() => {
            vi.useFakeTimers();
            at = { card: 500, button: 100, scrolled: 0 };
            resized = [];
            watched = [];
            vi.stubGlobal(
                "ResizeObserver",
                class {
                    constructor(callback: () => void) {
                        resized.push(callback);
                    }
                    observe(element: Element) {
                        watched.push(element);
                    }
                    disconnect() {}
                }
            );
            vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
                const top = this.classList.contains("ask")
                    ? at.card
                    : this.closest(".ask")
                    ? at.card + at.button - at.scrolled
                    : 0;
                return { top, left: 0 } as DOMRect;
            });
        });

        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
            vi.useRealTimers();
        });

        const approve = () => click(target.querySelector('[data-option="approve"]'));
        const wait = async (ms: number) => {
            await vi.advanceTimersByTimeAsync(ms);
            await tick();
        };
        async function pinnedShown(value = ask()) {
            await show(value, { docked: true });
            await wait(1_000);
        }
        /** A row or card under the pinned one comes, and pushes it up. */
        async function rowComes() {
            at.card -= 56;
            const row = document.createElement("div");
            target.appendChild(row);
            await tick();
            return row;
        }

        it("takes no tap for a moment when a row under it comes or goes", async () => {
            await pinnedShown();
            const row = await rowComes();
            await wait(400);
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            expect(watched).toContain(row);
            await wait(200);
            at.card += 56;
            row.remove();
            await tick();
            await wait(400);
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            await wait(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("takes the first tap once the move is a moment old, as the move was seen when it happened", async () => {
            await pinnedShown();
            await rowComes();
            await wait(600);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("takes no tap for a moment when the message box under it grows", async () => {
            await pinnedShown();
            at.card -= 20;
            resized.forEach((again) => again());
            await wait(400);
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            await wait(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("refuses a tap on buttons that moved unseen, and takes one a moment later", async () => {
            await pinnedShown();
            at.card -= 30;
            await approve();
            await click(byId("botAskClose"));
            expect(onTap).not.toHaveBeenCalled();
            await wait(600);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("is not left dead by a slide or the keyboard: a moment after it stops, a tap counts", async () => {
            await pinnedShown();
            for (let step = 0; step < 5; step++) {
                at.card -= 60;
                document.dispatchEvent(new Event("transitionend"));
                // eslint-disable-next-line no-await-in-loop
                await wait(100);
                // eslint-disable-next-line no-await-in-loop
                await approve();
            }
            expect(onTap).not.toHaveBeenCalled();
            await wait(500);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("takes a tap at once where something else changed and the buttons stayed", async () => {
            await pinnedShown();
            target.appendChild(document.createElement("div"));
            await tick();
            resized.forEach((again) => again());
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("takes no tap for a moment when the words of a tall card change and move its buttons inside it", async () => {
            await pinnedShown(ask({ unfolded: true }));
            at.button += 36;
            shown?.$set({ ask: ask({ unfolded: true, revision: 4, lines: [{ text: "Longer words" }] }) });
            await tick();
            await wait(400);
            await approve();
            expect(onTap).not.toHaveBeenCalled();
            await wait(200);
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("takes a tap at once after the person scrolls a tall card to its buttons", async () => {
            await pinnedShown();
            Object.defineProperty(byId("botAskCard"), "scrollTop", { get: () => at.scrolled });
            at.scrolled = 120;
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
        });
    });

    it("takes a tap at once on the same card as the bot server changes it", async () => {
        await show(ask(), { docked: true });
        shown?.$set({ ask: ask({ revision: 4 }) });
        await tick();
        await click(target.querySelector('[data-option="approve"]'));
        expect(onTap).toHaveBeenCalledTimes(1);
    });

    it("ignores a second tap while the first is on its way", async () => {
        let finish: (sent: boolean) => void = () => undefined;
        onTap.mockReturnValue(
            new Promise<boolean>((resolve) => {
                finish = resolve;
            })
        );
        await show(ask(), { docked: true });
        await click(target.querySelector('[data-option="approve"]'));
        await click(target.querySelector('[data-option="decline"]'));
        expect(onTap).toHaveBeenCalledTimes(1);
        finish(false);
        await tick();
        await tick();
        expect(byId("botAskSendFailed")).not.toBeNull();
        const clock = later();
        await click(target.querySelector('[data-option="decline"]'));
        clock.mockRestore();
        expect(onTap).toHaveBeenCalledTimes(2);
    });

    it("lets the person try again when the bot server never answers a sent tap", async () => {
        vi.useFakeTimers();
        try {
            await show(ask(), { docked: true });
            await click(target.querySelector('[data-option="approve"]'));
            await vi.advanceTimersByTimeAsync(1);
            expect((target.querySelector('[data-option="decline"]') as HTMLButtonElement).disabled).toBe(true);
            await vi.advanceTimersByTimeAsync(10_000);
            await tick();
            expect((target.querySelector('[data-option="decline"]') as HTMLButtonElement).disabled).toBe(false);
            expect(byId("botAskSendFailed")).not.toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("says so when Review again could not be sent on a card that already ended", async () => {
        onTap.mockResolvedValue(false);
        await show(ask({ answer: { closed: true } }));
        await click(byId("botAskReviewAgain"));
        await tick();
        expect(byId("botAskSendFailed")).not.toBeNull();
        expect((byId("botAskReviewAgain") as HTMLButtonElement).disabled).toBe(false);
    });

    it("makes the whole details box the button, folded to start", async () => {
        await show(ask(), { docked: true });
        const box = byId("botAskDetails") as HTMLButtonElement;
        expect(box.tagName).toBe("BUTTON");
        expect(box.getAttribute("aria-expanded")).toBe("false");
        expect(box.textContent).toContain("Show all 5 details");
        expect(box.textContent).not.toContain("Priority");
        await click(box);
        expect(box.getAttribute("aria-expanded")).toBe("true");
        expect(box.textContent).toContain("Priority");
        expect(box.textContent).toContain("Show less");
        await click(box);
        expect(box.textContent).toContain("Show all 5 details");
    });

    it("starts with every line showing when the card says its lines are what the person decides on", async () => {
        await show(ask({ unfolded: true }), { docked: true });
        const box = byId("botAskDetails") as HTMLButtonElement;
        expect(box.getAttribute("aria-expanded")).toBe("true");
        expect(box.textContent).toContain("Priority");
        expect(box.textContent).toContain("Show less");
    });

    it("shows a short card's details without a button", async () => {
        await show(ask({ lines: [{ label: "Team", text: "WEB" }] }), { docked: true });
        expect(byId("botAskDetails")?.tagName).toBe("DIV");
    });

    it("pages between waiting cards and warns about one that closes soon", async () => {
        const onNext = vi.fn();
        const onShowQueued = vi.fn();
        await show(ask(), {
            docked: true,
            position: { at: 1, total: 2 },
            queuedClosingSoon: { at: 2, total: 2 },
            onNext,
            onShowQueued,
        });
        expect(text()).toContain("1 of 2");
        expect((byId("botAskPrevious") as HTMLButtonElement).disabled).toBe(true);
        await click(byId("botAskNext"));
        expect(onNext).toHaveBeenCalled();
        expect(text()).toContain("Card 2 of 2 closes in 1 min");
        await click(byId("botAskShowQueued"));
        expect(onShowQueued).toHaveBeenCalled();
    });

    it("closes quietly with X", async () => {
        await show(ask(), { docked: true });
        await click(byId("botAskClose"));
        expect(onTap.mock.calls[0][1]).toEqual({ action: "close" });
    });

    it("warns a minute before it closes and offers more time", async () => {
        await show(ask({ expiresAt: NOW + 90_000 }), { docked: true });
        expect(byId("botAskMoreTime")).toBeNull();
        shown?.$destroy();
        await show(ask({ expiresAt: NOW + 45_000 }), { docked: true });
        expect(text()).toContain("This card closes in 1 min");
        await click(byId("botAskMoreTime"));
        expect(onTap.mock.calls[0][1]).toEqual({ action: "moreTime" });
    });

    it("is a small card with its own buttons and X on a short chat, and keeps the paging", async () => {
        const onNext = vi.fn();
        await show(ask(), { docked: true, compact: true, position: { at: 1, total: 2 }, onNext });
        expect(byId("botAskMini")).not.toBeNull();
        expect(byId("botAskCard")).toBeNull();
        expect(byId("botAskBar")).toBeNull();
        expect(byId("botAskOpen")).toBeNull();
        expect(text()).toContain("Linear SH needs your answer");
        expect(text()).toContain("Create a Linear issue");
        expect(text()).toContain("1 of 2");
        const options = [...target.querySelectorAll<HTMLElement>('[data-testid="botAskOption"]')];
        // The third answer has its own row; "don't" and the action sit side by side under it
        expect(options.map((option) => option.dataset.option)).toEqual(["approveAndRemember", "decline", "approve"]);
        await click(byId("botAskNext"));
        expect(onNext).toHaveBeenCalled();
        await click(target.querySelector('[data-option="approve"]'));
        expect(onTap.mock.calls[0][1]).toEqual({ action: "decide", option: "approve" });
    });

    it("says on the small card whose account it uses, and nothing where the card names none", async () => {
        await show(ask(), { docked: true, compact: true });
        expect(byId("botAskMini")?.querySelector('[data-testid="botAskActs"]')?.textContent).toContain(
            "Uses Sara's Linear account"
        );
        // A payment on a page is the Brick's own card: it names its App on its "through" line and has no account line
        const lines = [
            { label: "page", text: "Pottery classes" },
            { label: "price", text: "45 KWD" },
            { label: "through", text: "Stripe" },
        ];
        shown?.$set({ ask: ask({ actsAs: undefined, title: "Take payments on a page", lines }) });
        await tick();
        expect(byId("botAskActs")).toBeNull();
        expect(byId("botAskGlance")?.textContent).toContain("Stripe");
    });

    it("closes with X from the small card", async () => {
        await show(ask(), { docked: true, compact: true });
        await click(byId("botAskClose"));
        expect(onTap.mock.calls[0][1]).toEqual({ action: "close" });
    });

    it("says on the small card that a yes can be said, on the buttons' row, only when it can", async () => {
        await show(ask(), { docked: true, compact: true });
        expect(byId("botAskSayYes")).toBeNull();
        shown?.$set({ ask: ask({ sayYes: true }) });
        await tick();
        const row = target.querySelector(".ask-pair");
        expect(row?.querySelector('[data-testid="botAskSayYes"]')?.textContent).toBe("Say yes, or tap");
        expect(row?.querySelectorAll('[data-testid="botAskOption"]')).toHaveLength(2);
    });

    it("says who is paid and how much on the small card, whole, with nothing else to open", async () => {
        const pay = { who: "Noor Flowers and Garden Centre of Salmiya", amount: "45 KWD" };
        const lines = [
            { label: "Payee", text: pay.who },
            { label: "Amount", text: "45 KWD" },
        ];
        await show(ask({ sayYes: true, pay, lines }), { docked: true, compact: true });
        expect(byId("botAskPay")?.textContent?.replace(/\s+/g, " ").trim()).toBe(`${pay.who} · 45 KWD`);
        expect(byId("botAskPay")?.querySelector(".truncate")).toBeNull();
        expect(byId("botAskSeeAll")).toBeNull();
        expect(text()).not.toContain("See all");
    });

    it("offers See all where a payment has more lines, which opens the full card with all of them", async () => {
        const onOpen = vi.fn();
        const pay = { who: "Ali", amount: "5 KWD", request: true as const };
        const lines = [
            { label: "From", text: "Ali" },
            { label: "Amount", text: "5 KWD" },
            { label: "Note", text: "Dinner" },
            { label: "Due", text: "Sunday" },
        ];
        await show(ask({ sayYes: true, pay, lines }), { docked: true, compact: true, onOpen });
        expect(byId("botAskPay")?.textContent?.replace(/\s+/g, " ").trim()).toBe("Money request · Ali · 5 KWD");
        expect(byId("botAskGlance")?.textContent).toContain("See all");
        await click(byId("botAskSeeAll"));
        expect(onOpen).toHaveBeenCalled();
        expect(onTap).not.toHaveBeenCalled();
        shown?.$set({ compact: false });
        await tick();
        expect(byId("botAskDetails")?.getAttribute("aria-expanded")).toBe("true");
        expect(byId("botAskDetails")?.textContent).toContain("Sunday");
    });

    it("starts a long card with its first lines and See all, never cutting who it goes to", async () => {
        await show(
            ask({
                lines: [
                    { label: "Subject", text: "Pottery class dates" },
                    { label: "Message", text: "Hi Ali, the new class starts on Sunday" },
                    { label: "Signature", text: "Sara" },
                    { label: "Cc", text: "everyone@example.com" },
                ],
            }),
            { docked: true, compact: true }
        );
        const rows = [...byId("botAskGlance")!.querySelectorAll(".ask-row-end > span:first-child")];
        expect(rows.map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
            "Subject Pottery class dates",
            "Message Hi Ali, the new class starts on Sunday",
            "Cc everyone@example.com",
        ]);
        expect(rows.map((row) => row.classList.contains("ask-whole"))).toEqual([false, false, true]);
        expect(byId("botAskGlance")?.textContent).toContain("See all");
    });

    it("takes no tap for a moment when the small card becomes the full one", async () => {
        vi.useFakeTimers();
        try {
            await show(ask(), { docked: true, compact: true });
            shown?.$set({ compact: false });
            await tick();
            await click(target.querySelector('[data-option="approve"]'));
            expect(onTap).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(600);
            await click(target.querySelector('[data-option="approve"]'));
            expect(onTap).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    describe("where the small card can't show whole", () => {
        // jsdom lays nothing out: the card is taller than its room while `squeezed`, and `room` is the message list's height
        let squeezed = true;
        let room = 0;
        let resized: Array<() => void> = [];
        let list: HTMLElement;

        beforeEach(() => {
            squeezed = true;
            room = 0;
            resized = [];
            list = document.createElement("div");
            list.setAttribute("data-chat-messages", "");
            Object.defineProperty(list, "clientHeight", { get: () => room });
            target.appendChild(list);
            vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
                return squeezed && this.classList.contains("ask-mini") ? 300 : 0;
            });
            vi.stubGlobal(
                "ResizeObserver",
                class {
                    constructor(callback: () => void) {
                        resized.push(callback);
                    }
                    observe() {}
                    disconnect() {}
                }
            );
        });
        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        const settle = () =>
            new Promise<void>((resolve) => {
                setTimeout(resolve);
            });
        const payment = (over: Partial<BotAsk> = {}) =>
            ask({ sayYes: true, pay: { who: "Noor Flowers", amount: "45 KWD" }, lines: [], ...over });

        it("opens the full card by itself for who and how much, once, and has no answer button meanwhile", async () => {
            const onOpen = vi.fn();
            await show(payment(), { docked: true, compact: true, onOpen });
            await settle();
            expect(onOpen).toHaveBeenCalledTimes(1);
            expect(byId("botAskBar")).not.toBeNull();
            expect(byId("botAskOption")).toBeNull();
            expect(byId("botAskPay")?.textContent).toContain("Noor Flowers");
            expect(byId("botAskPay")?.textContent).toContain("45 KWD");
            // The person lowers the sheet again: the bar stays, and nothing raises it under their finger
            shown?.$set({ compact: false });
            await settle();
            shown?.$set({ compact: true });
            await settle();
            expect(onOpen).toHaveBeenCalledTimes(1);
            expect(byId("botAskBar")).not.toBeNull();
            await click(byId("botAskOpen"));
            expect(onOpen).toHaveBeenCalledTimes(2);
        });

        it("raises the sheet once for a card, however often the bot server changes it without new facts", async () => {
            const onOpen = vi.fn();
            const to = [{ label: "To", text: "Noor Flowers" }];
            await show(payment({ lines: to }), { docked: true, compact: true, onOpen });
            await settle();
            expect(onOpen).toHaveBeenCalledTimes(1);
            // A new revision, then "say yes" and its who and how much go, and come back: the same facts
            const again = async (over: Partial<BotAsk>) => {
                shown?.$set({ ask: payment({ lines: to, revision: 4, ...over }) });
                await settle();
                resized.forEach((callback) => callback());
                await settle();
            };
            await again({});
            await again({ sayYes: undefined, pay: undefined });
            await again({ revision: 5 });
            expect(onOpen).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["who or how much", { pay: { who: "Noor Flowers", amount: "90 KWD" } }],
            ["its lines", { lines: [{ label: "To", text: "Someone else" }] }],
        ])("raises the sheet again when %s changed", async (_what, over) => {
            const onOpen = vi.fn();
            await show(payment(), { docked: true, compact: true, onOpen });
            await settle();
            shown?.$set({ ask: payment({ revision: 4, ...over }) });
            await settle();
            expect(onOpen).toHaveBeenCalledTimes(2);
        });

        it("does not raise the sheet under a person who lowers it after reading the full card", async () => {
            const onOpen = vi.fn();
            await show(payment(), { docked: true, compact: false, onOpen });
            shown?.$set({ compact: true });
            await settle();
            expect(byId("botAskBar")).not.toBeNull();
            expect(onOpen).not.toHaveBeenCalled();
        });

        it("opens by itself when the words grow where they were, as a font arriving makes them", async () => {
            const onOpen = vi.fn();
            squeezed = false;
            await show(payment(), { docked: true, compact: true, onOpen });
            await settle();
            expect(byId("botAskMini")).not.toBeNull();
            squeezed = true;
            resized.forEach((callback) => callback());
            await settle();
            expect(byId("botAskBar")).not.toBeNull();
            expect(onOpen).toHaveBeenCalledTimes(1);
        });

        it("only offers Open where the card says neither who, how much nor whose account", async () => {
            const onOpen = vi.fn();
            await show(ask({ actsAs: undefined }), { docked: true, compact: true, onOpen });
            await settle();
            expect(byId("botAskBar")).not.toBeNull();
            expect(byId("botAskOption")).toBeNull();
            expect(onOpen).not.toHaveBeenCalled();
        });

        it("opens the full card by itself where the account line can't show whole", async () => {
            const onOpen = vi.fn();
            await show(ask(), { docked: true, compact: true, onOpen });
            await settle();
            expect(byId("botAskBar")).not.toBeNull();
            expect(byId("botAskOption")).toBeNull();
            expect(onOpen).toHaveBeenCalledTimes(1);
        });

        const only = {
            apps: [
                {
                    id: "a1",
                    name: "Sara's Linear",
                    source: "listed",
                    bricks: [{ botId: "bot1", botName: "Linear SH", serverId: "s1" }],
                },
            ],
            bricks: [],
        };

        it("only offers Open where the only account is all the card would say", async () => {
            const onOpen = vi.fn();
            getMyApps.mockResolvedValue(only);
            await loadMyApps();
            await show(ask(), { docked: true, compact: true, botId: "bot1", onOpen });
            await settle();
            expect(byId("botAskBar")).not.toBeNull();
            expect(onOpen).not.toHaveBeenCalled();
        });

        it("opens the full card once a second account brings the line back and it can't show whole", async () => {
            const onOpen = vi.fn();
            getMyApps.mockResolvedValue(only);
            await loadMyApps();
            await show(ask(), { docked: true, compact: true, botId: "bot1", onOpen });
            await settle();
            expect(onOpen).not.toHaveBeenCalled();
            getMyApps.mockResolvedValue({
                apps: [...only.apps, { id: "a2", name: "Linear", source: "ready_made", bricks: [] }],
                bricks: [],
            });
            await loadMyApps();
            await settle();
            await settle();
            expect(onOpen).toHaveBeenCalledTimes(1);
        });

        describe("only because of the account line", () => {
            const apps = (...names: string[]) => ({
                apps: names.map((name, i) => ({
                    id: `a${i}`,
                    name,
                    source: "listed",
                    connected: true,
                    bricks: i === 0 ? [{ botId: "bot1", botName: "Linear SH", serverId: "s1" }] : [],
                })),
                bricks: [],
            });
            let answer: (value: unknown) => void = () => undefined;
            let onOpen = vi.fn();
            const wait = async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
            };
            const approve = () => click(target.querySelector('[data-option="approve"]'));

            beforeEach(() => {
                vi.useFakeTimers();
                onOpen = vi.fn();
                // Taller than its room with the account line on it, and only then
                vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
                    const line = this.querySelector<HTMLElement>('[data-testid="botAskActs"]');
                    return this.classList.contains("ask-mini") && line && line.style.display !== "none" ? 300 : 0;
                });
                getMyApps.mockReturnValue(
                    new Promise((resolve) => {
                        answer = resolve;
                    })
                );
            });
            afterEach(() => {
                vi.useRealTimers();
            });

            const draw = async (value: BotAsk) => {
                await show(value, { docked: true, compact: true, botId: "bot1", onOpen }, true);
                await wait(0);
            };
            const cards: Array<[string, BotAsk]> = [
                ["a card", ask({ actsAs: "Linear" })],
                ["a payment", payment({ actsAs: "Linear" })],
            ];

            it.each(cards)("never opens %s where the list, read soon, drops the line", async (_what, value) => {
                await draw(value);
                expect(onOpen).not.toHaveBeenCalled();
                expect(byId("botAskActs")).not.toBeNull();
                await approve();
                expect(onTap).not.toHaveBeenCalled();
                answer(apps("Linear"));
                await wait(100);
                expect(byId("botAskActs")).toBeNull();
                expect(byId("botAskMini")).not.toBeNull();
                await wait(1_000);
                expect(onOpen).not.toHaveBeenCalled();
                await approve();
                expect(onTap).toHaveBeenCalledTimes(1);
            });

            it.each(cards)("opens %s once the read says the line stays", async (_what, value) => {
                await draw(value);
                expect(onOpen).not.toHaveBeenCalled();
                answer(apps("Linear", "Work Linear"));
                await wait(100);
                expect(onOpen).toHaveBeenCalledTimes(1);
                expect(byId("botAskOption")).toBeNull();
            });

            it.each(cards)("opens %s after its first moment where the read has not ended", async (_what, value) => {
                await draw(value);
                await wait(400);
                await approve();
                expect(onOpen).not.toHaveBeenCalled();
                expect(onTap).not.toHaveBeenCalled();
                await wait(200);
                expect(onOpen).toHaveBeenCalledTimes(1);
                expect(byId("botAskOption")).toBeNull();
            });

            it("opens at once a payment that is too tall without the line too", async () => {
                vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
                    return this.classList.contains("ask-mini") ? 300 : 0;
                });
                await draw(payment({ actsAs: "Linear" }));
                expect(onOpen).toHaveBeenCalledTimes(1);
            });
        });

        it("brings the buttons back when there is room again, taking no tap for a moment", async () => {
            await show(ask(), { docked: true, compact: true });
            await settle();
            expect(byId("botAskBar")).not.toBeNull();
            squeezed = false;
            room = 200;
            resized.forEach((callback) => callback());
            await settle();
            expect(byId("botAskBar")).toBeNull();
            await click(target.querySelector('[data-option="approve"]'));
            expect(onTap).not.toHaveBeenCalled();
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 600);
            });
            await click(target.querySelector('[data-option="approve"]'));
            expect(onTap).toHaveBeenCalledTimes(1);
        });
    });

    describe("whose account, on the small card", () => {
        const app = (id: string, name: string, over: Record<string, unknown> = {}) => ({
            id,
            name,
            source: "listed",
            connected: true,
            bricks: [],
            ...over,
        });
        const mine = app("a1", "Linear", { bricks: [{ botId: "bot1", botName: "Linear SH", serverId: "s1" }] });
        const answer = (...apps: unknown[]) => ({ apps, bricks: [] });
        const small = { docked: true, compact: true, botId: "bot1" };
        const card = (over: Partial<BotAsk> = {}) => ask({ actsAs: "Linear", ...over });
        const line = () => byId("botAskActs");
        const read = () =>
            new Promise<void>((resolve) => {
                setTimeout(resolve);
            });
        const approve = () => click(target.querySelector('[data-option="approve"]'));
        /** A read of Orbit the test ends by hand */
        function pending() {
            let done: (value: unknown) => void = () => undefined;
            getMyApps.mockReturnValueOnce(
                new Promise((resolve) => {
                    done = resolve;
                })
            );
            return async (value: unknown) => {
                done(value);
                await read();
            };
        }

        it("leaves the line out where they have only that one, from the first draw once it was read", async () => {
            getMyApps.mockResolvedValue(answer(mine));
            await loadMyApps();
            const again = pending();
            await show(card(), small);
            expect(line()).toBeNull();
            expect(text()).not.toContain("Uses");
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
            await again(answer(mine));
            expect(line()).toBeNull();
        });

        it("says it until the list is read, then drops it, taking no tap for a moment", async () => {
            const orbit = pending();
            await show(card(), small);
            expect(line()).not.toBeNull();
            // Waiting for the list holds no tap back
            await click(byId("botAskClose"));
            expect(onTap).toHaveBeenCalledTimes(1);
            shown?.$set({ ask: card({ revision: 4 }) });
            await orbit(answer(mine));
            expect(line()).toBeNull();
            await approve();
            expect(onTap).toHaveBeenCalledTimes(1);
            later();
            await approve();
            expect(onTap).toHaveBeenCalledTimes(2);
        });

        describe("on a list read before", () => {
            beforeEach(async () => {
                getMyApps.mockResolvedValue(answer(mine));
                await loadMyApps();
                vi.useFakeTimers();
            });
            afterEach(() => {
                vi.useRealTimers();
            });
            const wait = async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
            };
            /** A read of Orbit the test ends by hand */
            function slow() {
                let done: (value: unknown) => void = () => undefined;
                getMyApps.mockReturnValueOnce(
                    new Promise((resolve) => {
                        done = resolve;
                    })
                );
                return async (value: unknown) => {
                    done(value);
                    await wait(0);
                };
            }

            it("brings the line back after the card's first moment where its read is slow", async () => {
                const orbit = slow();
                await show(card(), small, true);
                await wait(400);
                expect(line()).toBeNull();
                await wait(150);
                expect(line()?.textContent).toContain("Uses Linear account");
                await approve();
                await wait(400);
                await approve();
                expect(onTap).not.toHaveBeenCalled();
                await wait(200);
                await approve();
                expect(onTap).toHaveBeenCalledTimes(1);
                // Then the read says one: the line goes, again with a moment without taps
                shown?.$set({ ask: card({ revision: 4 }) });
                await orbit(answer(mine));
                expect(line()).toBeNull();
                await approve();
                expect(onTap).toHaveBeenCalledTimes(1);
                await wait(600);
                await approve();
                expect(onTap).toHaveBeenCalledTimes(2);
            });

            it("changes nothing where its read is fast, and holds no tap longer", async () => {
                await show(card(), small, true);
                await wait(50);
                expect(line()).toBeNull();
                await wait(460);
                expect(line()).toBeNull();
                await approve();
                expect(onTap).toHaveBeenCalledTimes(1);
            });

            it("does not take a read that was already on its way for this card's", async () => {
                const before = slow();
                const asked = loadMyApps();
                const mineNow = slow();
                await show(card(), small, true);
                await before(answer(mine));
                await asked;
                await wait(600);
                expect(line()).not.toBeNull();
                await mineNow(answer(mine));
                expect(line()).toBeNull();
            });
        });

        it.each<[string, unknown[], Record<string, unknown>]>([
            ["they have two", [mine, app("a2", "Work Linear")], {}],
            ["a link they named could be the same", [mine, app("a2", "Tracker", { source: "link" })], {}],
            ["it is a team or lent App", [app("a2", "Gmail")], {}],
            ["the Brick is not known", [mine], { botId: undefined }],
        ])("says it where %s", async (_why, apps, props) => {
            getMyApps.mockResolvedValue(answer(...apps));
            await show(card(), { ...small, ...props });
            await read();
            expect(line()?.textContent).toContain("Uses Linear account");
        });

        it("says it where the list could not be read, also after it once was", async () => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            getMyApps.mockRejectedValueOnce(new Error("down"));
            await show(card(), small);
            await read();
            expect(line()).not.toBeNull();
            getMyApps.mockResolvedValueOnce(answer(mine));
            await loadMyApps();
            await tick();
            expect(line()).toBeNull();
            getMyApps.mockRejectedValueOnce(new Error("down"));
            await loadMyApps();
            await tick();
            expect(line()).not.toBeNull();
        });

        it("reads the list once for each card, however often the card is drawn again", async () => {
            getMyApps.mockResolvedValue(answer(mine));
            await show(card(), small);
            await read();
            const drawAgain = async (revision: number) => {
                shown?.$set({ ask: card({ revision }), now: NOW + revision, compact: false });
                await tick();
                shown?.$set({ compact: true });
                await read();
            };
            await drawAgain(4);
            await drawAgain(5);
            expect(getMyApps).toHaveBeenCalledTimes(1);
            shown?.$set({ ask: card({ id: "act_2" }) });
            await read();
            shown?.$set({ ask: card() });
            await read();
            expect(getMyApps).toHaveBeenCalledTimes(2);
        });

        it("reads nothing for the full card, which always says whose account", async () => {
            getMyApps.mockResolvedValue(answer(mine));
            await loadMyApps();
            getMyApps.mockClear();
            await show(card(), { ...small, compact: false });
            await read();
            expect(line()?.textContent).toContain("Uses Linear account");
            expect(getMyApps).not.toHaveBeenCalled();
        });
    });

    it("mirrors the previous and next arrows right to left", async () => {
        await show(ask(), { docked: true, position: { at: 1, total: 2 } });
        for (const id of ["botAskPrevious", "botAskNext"]) {
            expect(byId(id)?.querySelector("svg")?.getAttribute("class")).toContain("rtl:-scale-x-100");
        }
    });

    it("says it asks every time for deletes and sends", async () => {
        await show(ask({ everyTime: true, options: [ask().options[0], ask().options[2]] }), { docked: true });
        expect(text()).toContain("Uses Sara's Linear account · Asks every time");
        expect(target.querySelectorAll('[data-testid="botAskOption"]')).toHaveLength(2);
    });

    it("tells a manager that nobody has confirmed the tool yet", async () => {
        await show(ask({ notReviewed: true }), { docked: true });
        expect(text()).toContain(
            "Nobody has confirmed this tool yet, so only people who manage Linear SH can use the tool for now."
        );
    });

    describe("once it ended, in the chat", () => {
        it("tells what was picked and what the bot got back", async () => {
            await show(ask({ answer: { option: "approve", result: "Created WEB-412." } }));
            expect(text()).toContain("You picked Create issue");
            expect(text()).toContain("Created WEB-412.");
            expect(byId("botAskOption")).toBeNull();
        });

        it("never draws an answer that looks like code, but keeps a plain-word one", async () => {
            await show(ask({ answer: { option: "approve", result: '{"successful":true,"data":{"messages":[]}}' } }));
            expect(text()).toContain("You picked Create issue");
            expect(text()).not.toContain("successful");
            expect(target.querySelector(".ask-result")).toBeNull();
            await show(ask({ answer: { option: "approve", result: '  ["a","b"]' } }));
            expect(target.querySelector(".ask-result")).toBeNull();
            await show(ask({ answer: { option: "approve", result: "Created 2 events." } }));
            expect(text()).toContain("Created 2 events.");
        });

        it("hides fenced data too, and keeps a bracketed word before plain text", async () => {
            await show(ask({ answer: { option: "approve", result: '```json\n{"ok":true}\n```' } }));
            expect(target.querySelector(".ask-result")).toBeNull();
            await show(ask({ answer: { option: "approve", result: "```json\n[1]\n```" } }));
            expect(target.querySelector(".ask-result")).toBeNull();
            await show(ask({ answer: { option: "approve", result: "[]" } }));
            expect(target.querySelector(".ask-result")).toBeNull();
            await show(ask({ answer: { option: "approve", result: "[Gmail] Message sent successfully." } }));
            expect(text()).toContain("[Gmail] Message sent successfully.");
            await show(ask({ answer: { option: "approve", result: "[2024-05-01] Message sent" } }));
            expect(text()).toContain("[2024-05-01] Message sent");
        });

        it("says how long allow more lasts and offers Ask me again", async () => {
            await show(
                ask({
                    answer: {
                        option: "approveAndRemember",
                        allowedMore: "Until 1 hour without your messages, 8 hours at most",
                    },
                })
            );
            expect(text()).toContain("Until 1 hour without your messages, 8 hours at most");
            await click(byId("botAskAskAgain"));
            expect(onTap.mock.calls[0][1]).toEqual({ action: "askAgain" });
        });

        it("says nothing was done after Don't create", async () => {
            await show(ask({ answer: { option: "decline", result: "Linear SH didn't create anything." } }));
            expect(text()).toContain("You picked Don't create");
            expect(text()).toContain("Linear SH didn't create anything.");
        });

        it("says when the app gave no answer and never retries by itself", async () => {
            await show(
                ask({
                    answer: { option: "approve", unknown: true },
                    checkAt: { label: "Linear", url: "https://linear.app/team/WEB" },
                })
            );
            expect(text()).toContain(
                "Linear gave no answer, so Linear SH can't tell if “Create a Linear issue” worked. Check Linear before trying again."
            );
            const link = target.querySelector("a") as HTMLAnchorElement;
            expect(link.textContent?.trim()).toBe("Open Linear");
            expect(link.getAttribute("href")).toBe("https://linear.app/team/WEB");
            expect(link.getAttribute("rel")).toContain("noopener");
        });

        it("says the person typed something else", async () => {
            await show(ask({ answer: { typed: true } }));
            expect(text()).toContain("You typed something else, so nothing was done");
        });

        it("says the person closed it, with Review again", async () => {
            await show(ask({ answer: { closed: true } }));
            expect(text()).toContain("You closed this card, so nothing was done");
            await click(byId("botAskReviewAgain"));
            expect(onTap.mock.calls[0][1]).toEqual({ action: "reviewAgain" });
        });

        it("says nobody answered, even before the bot server says so", async () => {
            await show(ask({ expiresAt: NOW - 1 }));
            expect(text()).toContain("No answer in 10 min, so nothing was done");
            expect(byId("botAskReviewAgain")).not.toBeNull();
            expect(byId("botAskOption")).toBeNull();
        });
    });

    // The card follows the interface's direction: with dir="auto", an Arabic line that starts with a Latin name turned around
    it("follows the interface's direction, keeping each name and value in its own", async () => {
        const isolated = () => [...target.querySelectorAll("bdi")].map((bdi) => bdi.textContent);
        await show(ask({ lines: [{ label: "Amount", text: "45 KWD" }] }), { docked: true });
        expect(target.querySelector("[dir]")).toBeNull();
        expect(isolated()).toEqual(
            expect.arrayContaining(["Linear SH", "Create a Linear issue", "Sara's Linear", "Amount", "45 KWD"])
        );
        expect(text()).toContain("Linear SH needs your answer");
        expect(text()).not.toMatch(/[\u2068\u2069]/);
        shown?.$set({ compact: true });
        await tick();
        expect(target.querySelector("[dir]")).toBeNull();
        expect(isolated()).toEqual(expect.arrayContaining(["Linear SH", "Create a Linear issue"]));
    });

    it("says only the person who asked sees a card that came to them alone in nearby chat, while it waits (#1658)", async () => {
        await show(ask({ private: true }), { docked: true });
        expect(byId("botAskPrivate")?.textContent).toContain("Only you see this card");
    });

    it("shows no such line on a card in a direct message", async () => {
        await show(ask(), { docked: true });
        expect(byId("botAskPrivate")).toBeNull();
    });

    it("drops the line once the card ended, and says 'said' where the person may have spoken", async () => {
        await show(ask({ private: true, answer: { typed: true } }));
        expect(byId("botAskPrivate")).toBeNull();
        expect(text()).toContain("You said something else, so nothing was done");
    });

    it("keeps 'typed' in a direct message", async () => {
        await show(ask({ answer: { typed: true } }));
        expect(text()).toContain("You typed something else, so nothing was done");
    });
    describe("the link to what a Brick may do with the card's App (Ask, Do, Ignore)", () => {
        const app = { botId: "b1", serverId: "g1", name: "Gmail" };
        const reply = (over: Partial<BotAsk> = {}) =>
            ask({
                title: "Reply to an email",
                actsAs: "Gmail",
                options: [
                    { id: "approve", label: "Send reply" },
                    { id: "decline", label: "Don't send" },
                ],
                everyTime: true,
                app,
                ...over,
            });

        it("shows one quiet link under the buttons on the owner's waiting card, and opens the Brick's App screen", async () => {
            const onOpenApp = vi.fn();
            await show(reply(), { docked: true, botName: "Nudge", onOpenApp });
            const link = byId("botAskAppLink");
            expect(link?.textContent).toBe("What Nudge may do with Gmail");
            expect(link?.classList.contains("ask-option")).toBe(false);
            await click(link);
            expect(onOpenApp).toHaveBeenCalledWith(app);
            expect(onTap).not.toHaveBeenCalled();
        });

        it("is not there for a card of someone else's Brick, a card that is not an App's, or an answered card", async () => {
            await show(reply(), { docked: true, botName: "Nudge" });
            expect(byId("botAskAppLink")).toBeNull();
            shown?.$destroy();
            await show(reply({ app: undefined }), { docked: true, onOpenApp: vi.fn() });
            expect(byId("botAskAppLink")).toBeNull();
            shown?.$destroy();
            await show(reply({ answer: { option: "approve" } }), { onOpenApp: vi.fn() });
            expect(byId("botAskAppLink")).toBeNull();
        });
    });

    describe("the question card a bot shows before a big job (#1661)", () => {
        let target: HTMLElement;
        let shown: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;
        const onTap = vi.fn();

        const question = (over: Partial<BotAsk> = {}, multiple = false): BotAsk => ({
            id: "q-1",
            revision: 1,
            title: "What should the launch party sound like?",
            lines: [],
            options: [],
            question: {
                multiple,
                choices: [
                    { id: "c1", label: "Upbeat pop", line: "3 tracks, about 3 minutes each" },
                    { id: "c2", label: "Lo-fi background", line: "One 20-minute mix to talk over" },
                    { id: "c3", label: "Arabic house" },
                ],
            },
            expiresAt: NOW + 600_000,
            waitMinutes: 10,
            ...over,
        });

        beforeEach(() => {
            target = document.createElement("div");
            document.body.appendChild(target);
            vi.clearAllMocks();
            onTap.mockResolvedValue(true);
        });
        afterEach(() => {
            shown?.$destroy();
            shown = undefined;
            target.remove();
        });

        async function show(value: BotAsk, props: Record<string, unknown> = {}) {
            shown = drawCard(target, { ask: value, botName: "Melody", now: NOW, onTap, ...props });
            await tick();
        }
        const text = () => target.textContent?.replace(/\s+/g, " ") ?? "";
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const choices = () => [...target.querySelectorAll<HTMLButtonElement>('[data-testid="botAskChoice"]')];
        const click = async (element: HTMLElement | null) => {
            element?.click();
            await tick();
        };

        it("asks the question with equal choices, each with its short line, and none marked", async () => {
            await show(question(), { docked: true, position: { at: 1, total: 1 } });
            expect(text()).toContain("Melody needs your answer");
            expect(text()).toContain("What should the launch party sound like?");
            expect(choices().map((choice) => choice.textContent?.replace(/\s+/g, " ").trim())).toEqual([
                "Upbeat pop 3 tracks, about 3 minutes each",
                "Lo-fi background One 20-minute mix to talk over",
                "Arabic house",
            ]);
            // No approval options, no details box, no marked choice
            expect(byId("botAskOption")).toBeNull();
            expect(byId("botAskDetails")).toBeNull();
            expect(target.querySelector(".main")).toBeNull();
            expect(byId("botAskContinue")).toBeNull();
        });

        it("is answered by one tap, which sends only the card and the id of the choice", async () => {
            await show(question(), { docked: true });
            await click(choices()[1]);
            expect(onTap).toHaveBeenCalledTimes(1);
            expect(onTap.mock.calls[0][0].id).toBe("q-1");
            expect(onTap.mock.calls[0][1]).toEqual({ action: "pick", choices: ["c2"] });
        });

        it("ignores a second tap while the first is on its way", async () => {
            onTap.mockReturnValue(
                new Promise<boolean>(() => {
                    // never answers
                })
            );
            await show(question(), { docked: true });
            await click(choices()[0]);
            await click(choices()[1]);
            expect(onTap).toHaveBeenCalledTimes(1);
        });

        it("ticks choices when more than one is allowed, and Continue with N sends them in the order shown", async () => {
            await show(question({}, true), { docked: true });
            const continueButton = byId("botAskContinue") as HTMLButtonElement;
            expect(continueButton.textContent?.trim()).toBe("Continue with 0");
            expect(continueButton.disabled).toBe(true);
            await click(choices()[2]);
            await click(choices()[0]);
            expect(onTap).not.toHaveBeenCalled();
            expect(choices().map((choice) => choice.getAttribute("aria-checked"))).toEqual(["true", "false", "true"]);
            expect((byId("botAskContinue") as HTMLButtonElement).textContent?.trim()).toBe("Continue with 2");
            expect((byId("botAskContinue") as HTMLButtonElement).disabled).toBe(false);
            await click(byId("botAskContinue"));
            expect(onTap.mock.calls[0][1]).toEqual({ action: "pick", choices: ["c1", "c3"] });
        });

        it("unticks a choice tapped twice", async () => {
            await show(question({}, true), { docked: true });
            await click(choices()[0]);
            await click(choices()[0]);
            expect(choices()[0].getAttribute("aria-checked")).toBe("false");
            expect((byId("botAskContinue") as HTMLButtonElement).disabled).toBe(true);
        });

        it("starts with nothing ticked again when the bot server changes the card", async () => {
            await show(question({}, true), { docked: true });
            await click(choices()[0]);
            shown?.$set({ ask: question({ revision: 2 }, true) });
            await tick();
            expect(choices().every((choice) => choice.getAttribute("aria-checked") === "false")).toBe(true);
        });

        it("says which choice was picked once answered, in the chat", async () => {
            await show(question({ answer: { picked: ["c1"] } }));
            expect(text()).toContain("What should the launch party sound like?");
            expect(byId("botAskPicked")?.textContent).toContain("You picked Upbeat pop");
            expect(choices()).toHaveLength(0);
        });

        it("lists more than one picked choice in words", async () => {
            await show(question({ answer: { picked: ["c1", "c3"] } }, true));
            expect(byId("botAskPicked")?.textContent).toContain("You picked Upbeat pop and Arabic house");
        });

        it("says when the answer was typed or said out loud", async () => {
            await show(question({ answer: { typed: true } }));
            expect(byId("botAskAnswered")?.textContent).toBe("You answered by typing");
            shown?.$destroy();
            await show(question({ answer: { spoken: true } }));
            expect(byId("botAskAnswered")?.textContent).toBe("You answered out loud");
            // Not the approval card's "nothing was done": a question only picks a direction
            expect(text()).not.toContain("nothing was done");
        });

        it("says no answer in time, with a way to ask again", async () => {
            await show(question({ expiresAt: NOW - 1 }));
            expect(text()).toContain("No answer in 10 min, so nothing was done");
            await click(byId("botAskReviewAgain"));
            expect(onTap.mock.calls[0][1]).toEqual({ action: "reviewAgain" });
        });

        it("closes with X and offers more time a minute before the end, like every card", async () => {
            await show(question({ expiresAt: NOW + 45_000 }), { docked: true });
            expect(text()).toContain("This card closes in 1 min");
            await click(byId("botAskMoreTime"));
            expect(onTap.mock.calls[0][1]).toEqual({ action: "moreTime" });
            shown?.$destroy();
            await show(question(), { docked: true });
            await click(byId("botAskClose"));
            expect(onTap.mock.calls[1][1]).toEqual({ action: "close" });
        });

        it("keeps its choices on the small card of a short chat", async () => {
            await show(question(), { docked: true, compact: true });
            expect(byId("botAskMini")?.textContent).toContain("What should the launch party sound like?");
            expect(choices()).toHaveLength(3);
            await click(choices()[1]);
            expect(onTap.mock.calls[0][1]).toEqual({ action: "pick", choices: ["c2"] });
        });

        it("tells the person in nearby chat that only they see it, as every nearby card does", async () => {
            await show(question({ private: true }), { docked: true });
            expect(byId("botAskPrivate")?.textContent).toContain("Only you see this card");
        });
    });

    describe("a Brick's own suggestions on the question card (#1995)", () => {
        let target: HTMLElement;
        let shown: { $destroy: () => void } | undefined;
        const onTap = vi.fn();
        loadLocale("en-US");
        const LL = i18nObject("en-US");

        beforeEach(() => {
            target = document.createElement("div");
            document.body.appendChild(target);
            vi.clearAllMocks();
            onTap.mockResolvedValue(true);
        });
        afterEach(() => {
            shown?.$destroy();
            shown = undefined;
            target.remove();
        });

        async function show(value: BotAsk, props: Record<string, unknown> = {}) {
            shown = drawCard(target, {
                ask: value,
                botName: "Brick",
                headLine: LL.chat.brick.suggests({ name: "Brick" }),
                docked: true,
                // A day later: the game's own card never runs out
                now: Date.now() + 24 * 3600 * 1000,
                onTap,
                ...props,
            });
            await tick();
        }
        const text = () => target.textContent?.replace(/\s+/g, " ") ?? "";
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const choices = () => [...target.querySelectorAll<HTMLButtonElement>('[data-testid="botAskChoice"]')];
        const click = async (element: HTMLElement | null) => {
            element?.click();
            await tick();
        };

        it("offers the ways to start under the hello, as the Brick's suggestion and not as something it needs", async () => {
            await show(brickStartersCard(LL));
            expect(text()).toContain("Brick suggests");
            expect(text()).not.toContain("needs your answer");
            expect(text()).toContain("Where shall we start?");
            expect(choices().map((choice) => choice.textContent?.replace(/\s+/g, " ").trim())).toEqual([
                "See what I can do A few ideas to start with",
                "Connect my apps Email, calendar, GitHub and more",
                "Give me a goal I plan it and keep at it while you're away",
                "Make another Brick One for a single job, like your recipes",
            ]);
            // Nothing to approve, and no clock on it
            expect(byId("botAskOption")).toBeNull();
            expect(byId("botAskMoreTime")).toBeNull();
            expect(text()).not.toContain("closes in");
        });

        it("sends only the starter's id on a tap: the chat sends the person's words", async () => {
            const card = brickStartersCard(LL);
            await show(card);
            await click(choices()[0]);
            expect(onTap).toHaveBeenCalledTimes(1);
            expect(onTap.mock.calls[0][0]).toBe(card);
            expect(onTap.mock.calls[0][1]).toEqual({ action: "pick", choices: ["ideas"] });
        });

        it("lists the ideas under the Brick's answer, and a tap picks one", async () => {
            await show(brickIdeasCard(LL));
            expect(text()).toContain("Brick suggests");
            expect(text()).toContain("What shall I take on?");
            expect(choices().map((choice) => choice.dataset.choice)).toEqual([
                "brief",
                "watch",
                "goal",
                "write",
                "web",
                "file",
                "think",
            ]);
            await click(choices()[5]);
            expect(onTap.mock.calls[0][1]).toEqual({ action: "pick", choices: ["file"] });
        });

        it("closes with X, which is named plainly", async () => {
            await show(brickStartersCard(LL));
            expect(byId("botAskClose")?.getAttribute("aria-label")).toBe("Close");
            await click(byId("botAskClose"));
            expect(onTap.mock.calls[0][1]).toEqual({ action: "close" });
        });

        it.each([
            ["the ways to start", brickStartersCard(LL), "Where shall we start?"],
            ["the ideas", brickIdeasCard(LL), "What shall I take on?"],
            ["a guest's ways to start", guestStartersCard(LL), "Where shall we start?"],
        ])("is only the slim bar with Open on a short chat for %s", async (_what, card, title) => {
            const onOpen = vi.fn();
            await show(card, { compact: true, onOpen });
            expect(byId("botAskBar")?.textContent).toContain(title);
            expect(text()).toContain("Brick suggests");
            expect(byId("botAskMini")).toBeNull();
            expect(byId("botAskClose")).toBeNull();
            expect(choices()).toHaveLength(0);
            expect(onOpen).not.toHaveBeenCalled();
            await click(byId("botAskOpen"));
            expect(onOpen).toHaveBeenCalledTimes(1);
        });

        it("takes no tap on a choice for a moment after Open raised a menu", async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            try {
                await show(brickStartersCard(LL), { compact: true });
                vi.setSystemTime(Date.now() + 2_000);
                await click(byId("botAskOpen"));
                (shown as unknown as { $set: (props: object) => void }).$set({ compact: false });
                await tick();
                await click(choices()[0]);
                vi.setSystemTime(Date.now() + 400);
                await click(choices()[0]);
                expect(onTap).not.toHaveBeenCalled();
                vi.setSystemTime(Date.now() + 200);
                await click(choices()[0]);
                expect(onTap).toHaveBeenCalledTimes(1);
            } finally {
                vi.useRealTimers();
            }
        });

        it.each([
            [
                "an offer to make a Brick",
                brickOfferCard(
                    {
                        ask: "Make a recipes Brick?",
                        name: "Recipes",
                        line: "One job",
                        topic: "recipes",
                        instructions: "Keep recipes.",
                    },
                    LL
                ),
            ],
            ["the question before a new job", brickNewJobCard({ title: "Visa form", ask: true }, LL)],
            ["a new job to start", brickNewJobCard({ title: "Visa form" }, LL)],
            ["a guest asked to keep the Brick", guestKeepCard(LL)],
        ])("keeps its buttons on a short chat for %s", async (_what, card) => {
            await show(card, { compact: true });
            expect(byId("botAskMini")).not.toBeNull();
            expect(byId("botAskBar")).toBeNull();
            expect(choices().length).toBeGreaterThan(0);
        });
    });
});

describe("a card whose question is asked out loud (voice rule, 24 Dec 2026)", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;
    const onTap = vi.fn();
    const two = [
        { id: "approve" as const, label: "Send" },
        { id: "decline" as const, label: "Not now" },
    ];

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        onTap.mockReset().mockResolvedValue(true);
    });

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(value: BotAsk) {
        shown = new BotAskCard({ target, props: { ask: value, botName: "Scout", now: NOW, onTap } });
        await tick();
    }
    const say = () => target.querySelector('[data-testid="botAskSayYes"]')?.textContent;
    const order = () =>
        [...target.querySelectorAll<HTMLElement>('[data-testid="botAskOption"]')].map((b) => b.dataset.option);

    it("says a yes does it, then Not now and the action beside it, as drawn", async () => {
        await show(ask({ options: two, sayYes: true }));
        expect(say()).toBe("Say yes, or tap");
        expect(order()).toEqual(["decline", "approve"]);
        target.querySelector<HTMLElement>('[data-option="approve"]')?.click();
        expect(onTap).toHaveBeenCalledWith(expect.anything(), { action: "decide", option: "approve" });
    });

    it("is as before when it isn't asked out loud", async () => {
        await show(ask({ options: two }));
        expect(say()).toBeUndefined();
        expect(order()).toEqual(["approve", "decline"]);
    });

    it("says nothing about a yes once it ended or ran out", async () => {
        await show(ask({ options: two, sayYes: true, expiresAt: NOW - 1 }));
        expect(say()).toBeUndefined();
    });
});

describe("the card's own words in Arabic", () => {
    it("has every string the card, its small card and its slim bar show, with the same blanks to fill", async () => {
        type Words = { botAsk: Record<string, string>; brick: Record<string, unknown> };
        const en = (await import("../../../../../i18n/en-US/chat")).default as unknown as Words;
        const ar = (await import("../../../../../i18n/ar-SA/chat")).default as unknown as Words;
        const of = (words: Words) => ({
            ...words.botAsk,
            suggests: words.brick.suggests,
            closeSuggestion: words.brick.closeCard,
            cardLink: (words.brick as { apps: { control: { cardLink: string } } }).apps.control.cardLink,
        });
        // A translation names a blank without the type English gives it
        const blanks = (text: unknown) =>
            [...String(text).matchAll(/\{(\w+)(?::\w+)?\}/g)].map((found) => found[1]).sort();
        const arabic: Record<string, unknown> = of(ar);
        for (const [key, text] of Object.entries(of(en))) {
            expect(arabic[key], key).toMatch(/[\u0600-\u06ff]/);
            expect(blanks(arabic[key]), key).toEqual(blanks(text));
        }
    });
});

describe("the account's address on a waiting card", () => {
    let target: HTMLElement;
    let card: BotAskCard | undefined;
    const ADDRESS = "sara@noor.co";
    const gmail = (over: Record<string, unknown> = {}) => ({
        id: "a1",
        name: "Gmail",
        source: "ready_made",
        connected: true,
        account: ADDRESS,
        bricks: [{ botId: "bot1", botName: "Brick", serverId: "g1" }],
        ...over,
    });
    /** A second Gmail of theirs, which keeps the account line on the small card */
    const work = {
        id: "a2",
        name: "Work Gmail",
        source: "ready_made",
        connected: true,
        account: "sara@work.example",
        bricks: [],
    };
    const orbit = (...apps: unknown[]) => getMyApps.mockResolvedValue({ apps, bricks: [] });
    const send = (over: Partial<BotAsk> = {}) => ask({ title: "Send email", actsAs: "Gmail", grant: "g1", ...over });
    const line = () => target.querySelector('[data-testid="botAskActs"]');
    const read = () =>
        new Promise<void>((resolve) => {
            setTimeout(resolve);
        });
    async function draw(value: BotAsk, props: Record<string, unknown> = {}) {
        card?.$destroy();
        card = drawCard(target, { ask: value, botName: "Brick", botId: "bot1", now: NOW, docked: true, ...props });
        await read();
        await tick();
    }

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        getMyApps.mockReset();
        forgetMyApps();
    });
    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
    });

    it.each([
        ["the full card", false],
        ["the small card", true],
    ])("names it on %s, from the viewer's own Apps, and keeps it out of recordings", async (_what, compact) => {
        orbit(gmail(), work);
        await draw(send(), { compact });
        expect(line()?.textContent?.trim()).toBe(`From ${ADDRESS} on Gmail`);
        // Each name keeps its own direction inside a right-to-left line
        expect([...(line()?.querySelectorAll("bdi") ?? [])].map((part) => part.textContent)).toEqual([
            ADDRESS,
            "Gmail",
        ]);
        expect(line()?.classList.contains("ph-no-capture")).toBe(true);
    });

    it("keeps “asks every time” beside it", async () => {
        orbit(gmail());
        await draw(send({ everyTime: true }));
        expect(line()?.textContent?.replace(/\s+/g, " ").trim()).toMatch(new RegExp(`^From ${ADDRESS} on Gmail · .+`));
    });

    it("leaves the small card as it is where they have only one account, and names it on the full card", async () => {
        orbit(gmail());
        await draw(send(), { compact: true });
        expect(line()).toBeNull();
        await draw(send(), { compact: false });
        expect(line()?.textContent?.trim()).toBe(`From ${ADDRESS} on Gmail`);
    });

    it.each([
        ["an Orbit that sends no address", send(), gmail({ account: undefined })],
        ["a bot server that names no grant", send({ grant: undefined }), gmail()],
        ["a grant that is not one of theirs (someone else's App)", send({ grant: "g9" }), gmail()],
        ["another Brick's grant", send(), gmail({ bricks: [{ botId: "bot2", botName: "B", serverId: "g1" }] })],
        ["another App under that grant", send({ actsAs: "Calendar" }), gmail()],
        ["a sign-in that was lost", send(), gmail({ reconnectRequired: true })],
        ["an App not signed in", send(), gmail({ connected: false })],
        ["an address that hides characters", send(), gmail({ account: "sara\u202E@noor.co" })],
    ])("keeps the App's name for %s", async (_what, value, app) => {
        orbit(app);
        await draw(value);
        expect(line()?.textContent).toContain("Uses");
        expect(target.textContent).not.toContain("noor.co");
        expect(line()?.classList.contains("ph-no-capture")).toBe(false);
    });

    it("takes the ready-made App's grant from a bot server that sends only that", async () => {
        orbit(gmail());
        await draw(send({ grant: undefined, app: { botId: "bot1", serverId: "g1", name: "Gmail" } }));
        expect(line()?.textContent).toContain(ADDRESS);
    });

    it("never names an address read before this card, nor after a read that failed", async () => {
        orbit(gmail());
        await loadMyApps();
        // Since then the App was connected with another account, and this card's own read has not ended
        let answer: (value: unknown) => void = () => undefined;
        getMyApps.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        await draw(send());
        expect(target.textContent).not.toContain(ADDRESS);
        answer({ apps: [gmail({ account: "new@noor.co" })], bricks: [] });
        await read();
        await tick();
        expect(line()?.textContent).toContain("new@noor.co");

        getMyApps.mockRejectedValue(new Error("down"));
        const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await draw(send({ id: "act_2" }));
        expect(line()?.textContent?.trim()).toBe("Uses Gmail account");
        warned.mockRestore();
    });

    it("says only the App's name once the card has ended", async () => {
        orbit(gmail());
        await draw(send({ answer: { option: "approve" } }), { docked: false });
        expect(line()?.textContent).toContain("Uses Gmail account");
        expect(target.textContent).not.toContain(ADDRESS);
        expect(getMyApps).not.toHaveBeenCalled();
    });

    it("takes no tap for a moment when the address arrives on the small card", async () => {
        let answer: (value: unknown) => void = () => undefined;
        getMyApps.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const onTap = vi.fn(() => Promise.resolve(true));
        await draw(send(), { compact: true, onTap });
        expect(line()?.textContent?.trim()).toBe("Uses Gmail account");
        const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
        answer({ apps: [gmail(), work], bricks: [] });
        await read();
        await tick();
        expect(line()?.textContent).toContain(ADDRESS);
        target.querySelector<HTMLElement>('[data-option="approve"]')?.click();
        expect(onTap).not.toHaveBeenCalled();
        later.mockRestore();
    });

    it("takes no tap for a moment when the address arrives on the full card, or changes there", async () => {
        let answer: (value: unknown) => void = () => undefined;
        getMyApps.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const onTap = vi.fn(() => Promise.resolve(true));
        const approve = () => target.querySelector<HTMLElement>('[data-option="approve"]')?.click();
        await draw(send(), { compact: false, onTap });
        const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
        answer({ apps: [gmail()], bricks: [] });
        await read();
        await tick();
        expect(line()?.textContent).toContain(ADDRESS);
        approve();
        expect(onTap).not.toHaveBeenCalled();
        // A moment on, it takes taps again; then another read (another card's) names another account
        later.mockReturnValue(Date.now() + 1_000);
        orbit(gmail({ account: "new@noor.co" }));
        await loadMyApps(true);
        await tick();
        expect(line()?.textContent).toContain("new@noor.co");
        approve();
        expect(onTap).not.toHaveBeenCalled();
        later.mockRestore();
    });

    it.each([
        ["the full card", false],
        ["the small card", true],
    ])("says on %s that it closed because the App was signed in again, and offers it again", async (_what, compact) => {
        const onTap = vi.fn(() => Promise.resolve(true));
        await draw(send({ answer: { closed: true, signedInAgain: true } }), { docked: false, compact, onTap });
        expect(target.textContent).toContain("The App was signed in again, so nothing was done");
        expect(target.textContent).not.toContain("You closed this card");
        target.querySelector<HTMLElement>('[data-testid="botAskReviewAgain"]')?.click();
        expect(onTap).toHaveBeenCalledWith(expect.anything(), { action: "reviewAgain" });
        loadLocale("ar-SA");
        expect(i18nObject("ar-SA").chat.botAsk.signedInAgain()).toMatch(/[\u0600-\u06FF]/);
    });

    it("has both names in the Arabic line, each in its own direction", () => {
        loadLocale("ar-SA");
        const text = i18nObject("ar-SA").chat.botAsk.accountFrom({ account: "⁨sara@noor.co⁩", app: "⁨Gmail⁩" });
        expect(text).toBe("من ⁨sara@noor.co⁩ على ⁨Gmail⁩");
    });
});
