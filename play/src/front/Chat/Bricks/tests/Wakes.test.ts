/**
 * What wakes a Brick (approved item 44): the "What wakes <Brick>" page lists each watch with its own switch and offers
 * what else could be asked for, a watch's row on the goals disconnects in one tap, and the line above what a woken Brick
 * says.
 */
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickWake: vi.fn<(brickId: string) => Promise<unknown>>(),
    setBrickWakeMax: vi.fn<(brickId: string, itemId: string, max: number) => Promise<unknown>>(),
    getBrickWakePaces: vi.fn<(brickId: string, itemId: string) => Promise<unknown>>(),
    setBrickWakePace: vi.fn<(brickId: string, itemId: string, pace: number) => Promise<unknown>>(),
    getBrickItems: vi.fn<(brickId: string) => Promise<unknown>>(),
    getBrickDid: vi.fn<(brickId: string, before?: string, itemId?: string) => Promise<unknown>>(),
    tapBrickItem: vi.fn<(brickId: string, itemId: string, action: string) => Promise<unknown>>(),
    open: vi.fn<(brickId: string) => Promise<unknown>>(),
    send: vi.fn<(words: string) => void>(),
    warn: vi.fn<(message: string) => void>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the page reads on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getBrickWake: game.getBrickWake,
        setBrickWakeMax: game.setBrickWakeMax,
        getBrickWakePaces: game.getBrickWakePaces,
        setBrickWakePace: game.setBrickWakePace,
        getBrickItems: game.getBrickItems,
        getBrickDid: game.getBrickDid,
        getAllBrickItems: () => Promise.resolve({ items: [] }),
        onIdentityChange: () => undefined,
        tapBrickItem: game.tapBrickItem,
    },
}));
vi.mock("../BrickChat", () => ({ openBrickChat: game.open }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { writable } from "svelte/store";
import type { WakeOffer } from "@workadventure/shared-utils/src/WakeOffer";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { readBotAsk } from "../../Bots/BotAsk";
import { readWakeCaption, readWakeOffer } from "../../Bots/BotWake";
import { askWakeMax } from "../WakeMaxRequest";
import BotWakeOfferCard from "../../Bots/BotWakeOfferCard.svelte";
import BotAskCard from "../../Components/Bots/BotAskCard.svelte";
import { parseWakeChoices, wakeSuggestions, wakeWhat } from "../BrickWake";
import BrickGoalsGroup from "../BrickGoalsGroup.svelte";
import BrickWakesPage from "../BrickWakesPage.svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const may = [
    { heading: "lookUp", setting: "rightAway", stricter: false },
    { heading: "make", setting: "asksFirst", stricter: true },
    { heading: "change", setting: "asksFirst", stricter: false },
    { heading: "deleteSend", setting: "off", stricter: false },
];
const apps = [
    { serverId: "s1", name: "Shop Inbox", delivery: "direct", event: "NEW_MESSAGE", eventName: "New message", may },
    { serverId: "s2", name: "Team Inbox", delivery: "scheduled", event: null, eventName: null, may },
    { serverId: "s3", name: "Photo Box", delivery: "unavailable", event: null, eventName: null, may },
];

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
    await tick();
}

describe("what else could be asked for", () => {
    const parsed = parseWakeChoices({
        apps: [
            ...apps,
            { ...apps[0], event: "SECOND", eventName: "Second Trigger", logo: "https://elsewhere.test/a.png" },
            { ...apps[1], logo: "/api/me/apps/logo/team" },
        ],
        shortestRepeat: 30,
    }).apps;

    it("is one thing from each App nothing watches yet, and never an App with nothing to watch", () => {
        expect(wakeSuggestions(parsed, []).map((app) => app.serverId)).toEqual(["s1", "s2"]);
        expect(wakeSuggestions(parsed, ["s1", undefined]).map((app) => app.serverId)).toEqual(["s2"]);
    });

    it("says what an App reports in plain words, and takes a picture only from Orbit's own route", () => {
        expect(wakeWhat(parsed[3])).toBe("Second");
        expect(wakeWhat(parsed[1])).toBeNull();
        expect(parsed[3].logo).toBeNull();
        expect(parsed[4].logo).toBe("/api/me/apps/logo/team");
    });
});

describe("the caption above what a woken Brick says", () => {
    const content = { "universe.wake": { v: 1, app: "Shop Inbox", at: "2026-12-23T06:05:00.000Z" } };

    it("is read only from a bot’s own message with a whole field", () => {
        expect(readWakeCaption(`@bot_${BOT}:matrix.test`, content)).toEqual({
            app: "Shop Inbox",
            at: new Date("2026-12-23T06:05:00.000Z"),
        });
        expect(readWakeCaption("@sara:matrix.test", content)).toBeUndefined();
        expect(readWakeCaption(`@bot_${BOT}:matrix.test`, {})).toBeUndefined();
        expect(
            readWakeCaption(`@bot_${BOT}:matrix.test`, { "universe.wake": { v: 1, app: "A", at: "soon" } })
        ).toBeUndefined();
    });
});

describe("the page and the row", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        game.getBrickWake.mockResolvedValue({ apps, shortestRepeat: 30 });
        game.open.mockResolvedValue({ sendMessage: game.send });
        game.tapBrickItem.mockResolvedValue({});
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
    });

    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = (el: Element | null = target) => el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    async function press(id: string, nth = 0) {
        all(id)[nth].click();
        await settle();
    }
    const watch = (id: string, state: string, more: Record<string, unknown> = {}) => ({
        id,
        brickId: BOT,
        kind: "watch",
        words: "Draft a reply to a customer",
        cadence: { type: "none" },
        state,
        setBy: "you",
        lastRunAt: state === "on" ? new Date().toISOString() : null,
        wake: {
            app: "Shop Inbox",
            serverId: "s1",
            eventName: "New message",
            atOnce: true,
            maxPerDay: 20,
            restingUntil: null,
            title: "Refund emails",
            does: "Writes a reply.",
        },
        ...more,
    });
    const openPage = async () => {
        part = new BrickWakesPage({ target, props: { botId: BOT, name: "Atlas", onBack: () => undefined } });
        await settle();
    };

    it("lists each watch with what it does, when it last woke and its own switch", async () => {
        game.getBrickItems.mockResolvedValue({ items: [watch("w1", "on"), watch("w2", "paused")] });
        await openPage();
        expect(text()).toContain("What wakes Atlas");
        const rows = all("wakeRow");
        expect(text(rows[0])).toContain("Refund emails");
        expect(text(all("wakeRowLine")[0])).toMatch(/^Writes a reply\. Last woke today, /);
        expect(text(all("wakeRowLine")[1])).toBe("Writes a reply. Turned off");
        const [first, second] = all("wakeSwitch") as HTMLInputElement[];
        expect([first.checked, second.checked]).toEqual([true, false]);
        first.click();
        await settle();
        expect(game.tapBrickItem).toHaveBeenCalledWith(BOT, "w1", "pause");
        (all("wakeSwitch")[1] as HTMLInputElement).click();
        await settle();
        expect(game.tapBrickItem).toHaveBeenCalledWith(BOT, "w2", "resume");
    });

    it("opens a watch's own history from its row: what came of each look, then when", async () => {
        game.getBrickItems.mockResolvedValue({ items: [watch("w1", "on")] });
        game.getBrickDid.mockResolvedValue({
            runs: [
                {
                    runId: "r1",
                    itemId: "w1",
                    words: "Draft a reply to a customer",
                    kind: "watch",
                    dueAt: new Date().toISOString(),
                    finishedAt: new Date().toISOString(),
                    state: "done",
                    outcome: "quiet",
                    result: "Checked again, nothing new",
                },
            ],
            next: null,
        });
        await openPage();
        await press("wakeOpen");
        expect(game.getBrickDid).toHaveBeenCalledWith(BOT, undefined, "w1");
        expect(text()).toContain("Refund emails");
        expect(text(all("brickDidWatching")[0])).toBe("Watching Shop Inbox");
        expect(text(all("brickDidRun")[0])).toMatch(/^Checked again, nothing new ?Today, /);
        expect(all("wakeRow")).toHaveLength(0);
    });

    it("shows the switch as it really is when the change is refused", async () => {
        game.getBrickItems.mockResolvedValue({ items: [watch("w1", "on")] });
        game.tapBrickItem.mockRejectedValue(new Error("no"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await openPage();
        (all("wakeSwitch")[0] as HTMLInputElement).click();
        await settle();
        expect(game.warn).toHaveBeenCalled();
        expect((all("wakeSwitch")[0] as HTMLInputElement).checked).toBe(true);
    });

    it("offers what else to ask for, and asks for it in the Brick's chat", async () => {
        game.getBrickItems.mockResolvedValue({ items: [watch("w1", "on")] });
        await openPage();
        expect(all("wakeSuggestion").map((row) => text(row))).toEqual([
            expect.stringContaining("Something new in Team Inbox"),
        ]);
        await press("wakeAdd");
        expect(game.send).toHaveBeenCalledWith("Watch Team Inbox for this: Something new in Team Inbox");
        game.send.mockClear();
        await press("wakesTell");
        expect(game.open).toHaveBeenLastCalledWith(BOT);
        expect(game.send).not.toHaveBeenCalled();
    });

    it("still lists what is watched when the Apps cannot be read", async () => {
        game.getBrickItems.mockResolvedValue({ items: [watch("w1", "on")] });
        game.getBrickWake.mockRejectedValue(new Error("no"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await openPage();
        expect(all("wakeRow")).toHaveLength(1);
        expect(all("wakeSuggestion")).toHaveLength(0);
    });

    it("shows a legacy maximum, opens pace choices from the old link and disconnects in one tap", async () => {
        game.getBrickItems.mockResolvedValue({
            items: [
                {
                    id: "w1",
                    brickId: BOT,
                    kind: "watch",
                    words: "Draft a reply",
                    cadence: { type: "none" },
                    state: "on",
                    setBy: "you",
                    steps: [],
                    wake: {
                        app: "Shop Inbox",
                        eventName: "New message",
                        atOnce: true,
                        maxPerDay: 20,
                        restingUntil: null,
                    },
                },
            ],
        });
        game.getBrickWakePaces.mockResolvedValue({
            pace: 120,
            paces: [
                { pace: 0, use: "more_than_tasks" },
                { pace: 120, use: "quarter" },
            ],
        });
        game.setBrickWakePace.mockResolvedValue({ item: {} });
        const opened = vi.fn();
        part = new BrickGoalsGroup({
            target,
            props: { botId: BOT, name: "Atlas", open: true, onToggle: () => undefined, onOpenWakes: opened },
        });
        await settle();
        expect(text()).toContain("When it arrives in Shop Inbox · up to 20 a day · by you");
        expect(all("goalPause")).toHaveLength(0);
        expect(text(all("goalsWake")[0])).toBe("What wakes Atlas");
        await press("goalsWake");
        expect(opened).toHaveBeenCalled();
        askWakeMax("w1");
        await settle();
        expect(all("wakeNewMax")).toHaveLength(0);
        expect(game.getBrickWakePaces).toHaveBeenCalledWith(BOT, "w1");
        const choices = target.querySelectorAll<HTMLInputElement>('[data-testid="wakePaces"] input');
        expect(choices).toHaveLength(2);
        choices[1].click();
        await settle();
        expect(game.setBrickWakePace).toHaveBeenCalledWith(BOT, "w1", 120);
        expect(game.setBrickWakeMax).not.toHaveBeenCalled();
        await press("wakeDisconnect");
        expect(game.tapBrickItem).toHaveBeenCalledWith(BOT, "w1", "delete");
    });

    it("says how often a watch with a pace looks, and lets its owner pick another", async () => {
        game.getBrickItems.mockResolvedValue({
            items: [
                {
                    id: "w1",
                    brickId: BOT,
                    kind: "watch",
                    words: "Draft a reply",
                    cadence: { type: "none" },
                    state: "on",
                    setBy: "you",
                    wake: {
                        app: "Shop Inbox",
                        eventName: "New message",
                        atOnce: true,
                        maxPerDay: null,
                        paceMinutes: 120,
                        restingUntil: null,
                    },
                },
            ],
        });
        game.getBrickWakePaces.mockResolvedValue({
            pace: 120,
            paces: [
                { pace: 0, use: "more_than_tasks" },
                { pace: 120, use: "quarter" },
                { pace: 1440, use: "very_little" },
            ],
        });
        game.setBrickWakePace.mockResolvedValue({ item: {} });
        part = new BrickGoalsGroup({
            target,
            props: { botId: BOT, name: "Atlas", open: true, onToggle: () => undefined },
        });
        await settle();
        expect(text()).toContain("When it arrives in Shop Inbox · Every 2 hours · by you");
        expect(all("wakeChangeMax")).toHaveLength(0);
        await press("wakeChangePace");
        expect(game.getBrickWakePaces).toHaveBeenCalledWith(BOT, "w1");
        expect(text(all("wakePaces")[0])).toContain("About a quarter of your usage");
        all("wakePaces")[0].querySelectorAll("input")[2].click();
        await settle();
        expect(game.setBrickWakePace).toHaveBeenCalledWith(BOT, "w1", 1440);
        expect(all("wakePaces")).toHaveLength(0);
    });

    it("says on the row when nothing from the App can reach it", async () => {
        const row = (id: string, state: string, wake: Record<string, unknown>) => ({
            id,
            brickId: BOT,
            kind: "watch",
            words: "Draft a reply",
            cadence: { type: "none" },
            state,
            setBy: "you",
            wake: { app: "Shop Inbox", eventName: null, atOnce: true, maxPerDay: 20, restingUntil: null, ...wake },
        });
        game.getBrickItems.mockResolvedValue({
            items: [row("w1", "on", { cantHear: true }), row("w2", "on", { cantHear: false })],
        });
        part = new BrickGoalsGroup({
            target,
            props: { botId: BOT, name: "Atlas", open: true, onToggle: () => undefined },
        });
        await settle();
        expect(text().split("can't hear it right now")).toHaveLength(2);
        expect(text()).toContain("up to 20 a day · can't hear it right now");
    });
});

describe("the card in chat and the draft card", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;
    const bot = `@bot_${BOT}:matrix.test`;
    const offered: WakeOffer = {
        v: 1,
        serverId: "s1",
        event: "NEW_MESSAGE",
        app: "Shop Inbox",
        logo: null,
        words: "Get a reply ready",
        title: "Refund emails",
        does: "Writes a reply",
        when: "A refund email lands",
        then: "Atlas reads it and writes a reply",
        state: "offered",
    };

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
    });

    const one = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it("reads the card only from a bot's own notice", () => {
        const content = { msgtype: "m.notice", "universe.wake_offer": offered };
        expect(readWakeOffer(bot, content)?.title).toBe("Refund emails");
        expect(readWakeOffer("@sara:matrix.test", content)).toBeUndefined();
        expect(readWakeOffer(bot, { ...content, msgtype: "m.text" })).toBeUndefined();
    });

    it.each(["mail.new", null])("previews a legacy offer for %s before a separate start", async (event) => {
        const onStart = vi.fn(() => Promise.resolve());
        const offerStore = writable<WakeOffer>({ ...offered, event });
        part = new BotWakeOfferCard({
            target,
            props: { offerStore, cardEventId: "$card", botName: "Atlas", onStart },
        });
        await settle();
        one("wakeOfferStart")?.click();
        await settle();
        expect(one("wakeOfferMax")).toBeNull();
        expect(one("wakeOfferTime")).toBeNull();
        expect(onStart).toHaveBeenCalledWith({ cardEventId: "$card", timeZone: expect.any(String), preview: true });
        expect((one("wakeOfferStart") as HTMLButtonElement).disabled).toBe(true);
        offerStore.set({
            ...offered,
            event,
            pick: { pace: 120, paces: [{ pace: 120, use: "quarter" }], lastWeek: null, more: false },
        });
        await settle();
        expect(one("wakeOfferPace")).not.toBeNull();
        expect(onStart).toHaveBeenCalledTimes(1);
        one("wakeOfferStart")?.click();
        await settle();
        expect(onStart).toHaveBeenLastCalledWith({ cardEventId: "$card", timeZone: expect.any(String), pace: 120 });
    });

    it("says what it looks for and how often the Brick picked, starts with nothing typed, and lets them pick another", async () => {
        const onStart = vi.fn(() => Promise.resolve());
        const pick = {
            pace: 120 as const,
            paces: [
                { pace: 0 as const, use: "more_than_tasks" as const },
                { pace: 60 as const, use: "more_than_tasks" as const },
                { pace: 120 as const, use: "quarter" as const },
                { pace: 1440 as const, use: "very_little" as const },
            ],
            lastWeek: 2137,
            more: false,
        };
        part = new BotWakeOfferCard({
            target,
            props: { offerStore: writable({ ...offered, pick }), cardEventId: "$card", botName: "Atlas", onStart },
        });
        await settle();
        const said = () => (target.textContent ?? "").replace(/\s+/g, " ");
        expect(said()).toContain("Everything new in your Shop Inbox");
        expect(said()).toContain("Last week: about 2,100");
        expect(said()).toContain("I'll read what's new every 2 hours");
        expect(said()).toContain("Uses about a quarter of your usage");
        expect(said()).toContain("Nothing is sent without your yes");
        expect(said()).not.toContain("Once a day I also check");
        expect(one("wakeOfferJob")?.textContent).toBe("Get a reply ready");

        one("wakeOfferChange")?.click();
        await settle();
        expect(one("wakeOfferStart")).toBeNull();
        expect(said()).toContain("How often?");
        expect(said()).toContain("Or just tell me");
        const radios = target.querySelectorAll<HTMLInputElement>('[data-testid="wakeOfferPaces"] input');
        expect(radios).toHaveLength(4);
        radios[3].click();
        await settle();
        expect(said()).toContain("I'll read what's new once a day");
        expect(said()).toContain("Uses very little of your usage");

        one("wakeOfferStart")?.click();
        await settle();
        expect(one("wakeOfferMax")).toBeNull();
        expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ cardEventId: "$card", pace: 1440 }));
    });

    it("shows a search in plain words with last week's count, and its daily check", async () => {
        const pick = {
            pace: 0 as const,
            paces: [{ pace: 0 as const, use: "a_little" as const }],
            lastWeek: 4,
            more: false,
            search: "refund OR return",
            looksFor: "Mentions refund, return or money back.",
        };
        part = new BotWakeOfferCard({
            target,
            props: {
                offerStore: writable({ ...offered, then: "I'll have a reply ready soon after each", pick }),
                cardEventId: "$card",
                botName: "Atlas",
                onStart: vi.fn(),
            },
        });
        await settle();
        const said = (target.textContent ?? "").replace(/\s+/g, " ");
        expect(said).toContain("Refund emails");
        expect(said).toContain(
            "Mentions refund, return or money back. Last week: 4. Once a day I also check what that left out."
        );
        expect(said).toContain("I'll have a reply ready soon after each");
        expect(said).toContain("Uses a little of your usage");
    });

    it("offers nothing to start on a card a newer one replaced", async () => {
        part = new BotWakeOfferCard({
            target,
            props: {
                offerStore: writable({ ...offered, state: "replaced" as const }),
                cardEventId: "$card",
                botName: "Atlas",
                onStart: vi.fn(),
            },
        });
        await settle();
        expect(one("wakeOfferStart")).toBeNull();
        expect(one("wakeOfferProblem")?.textContent).toContain("A newer card below takes its place.");
    });

    it("draws a message a woken Brick would send as the draft, with Send, Edit and Skip", async () => {
        const ask = readBotAsk(
            bot,
            {
                msgtype: "m.notice",
                "universe.ask": {
                    v: 1,
                    kind: "approval",
                    id: "a1",
                    revision: 1,
                    title: "Reply to an email",
                    draft: true,
                    lines: [
                        { label: "To", text: "lina@example.com" },
                        { label: "Body", text: "Hi Lina, of course.", body: true },
                    ],
                    options: [
                        { id: "decline", label: "Skip" },
                        { id: "approve", label: "Send" },
                    ],
                    now: 0,
                    expiresAt: 600_000,
                },
            },
            Date.now()
        );
        expect(ask?.draft).toBe(true);
        if (!ask) return;
        const edit = vi.fn();
        part = new BotAskCard({ target, props: { ask, botName: "Atlas", onEditDraft: edit } });
        await settle();
        const buttons = [...target.querySelectorAll("button")].map((button) => button.textContent?.trim());
        expect(buttons).toEqual(["Send", "Edit", "Skip"]);
        one("botAskEdit")?.click();
        expect(edit).toHaveBeenCalledWith(ask);
    });
});
