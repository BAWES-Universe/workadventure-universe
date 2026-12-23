/**
 * "Wake <Brick> when something arrives" (approved item 44): each App says honestly what it can do, nothing is filled in for
 * the person, what is sent is only the App, the job and their own limit, and a wake's row disconnects in one tap. Also the
 * chat caption above what a woken Brick says.
 */
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickWake: vi.fn<(brickId: string) => Promise<unknown>>(),
    makeBrickWake: vi.fn<(brickId: string, wake: unknown) => Promise<unknown>>(),
    setBrickWakeMax: vi.fn<(brickId: string, itemId: string, max: number) => Promise<unknown>>(),
    getBrickItems: vi.fn<(brickId: string) => Promise<unknown>>(),
    tapBrickItem: vi.fn<(brickId: string, itemId: string, action: string) => Promise<unknown>>(),
    closeModal: vi.fn(),
    warn: vi.fn<(message: string) => void>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the sheet reads on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("svelte-modals", () => ({ closeModal: game.closeModal, openModal: vi.fn() }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getBrickWake: game.getBrickWake,
        makeBrickWake: game.makeBrickWake,
        setBrickWakeMax: game.setBrickWakeMax,
        getBrickItems: game.getBrickItems,
        tapBrickItem: game.tapBrickItem,
    },
}));
vi.mock("../BrickChat", () => ({ openBrickChat: vi.fn() }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { readWakeCaption } from "../../Bots/BotWake";
import { emptyWakeForm, parseWakeChoices, wakeRequest } from "../BrickWake";
import BrickGoalsGroup from "../BrickGoalsGroup.svelte";
import WakeSheet from "../WakeSheet.svelte";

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

describe("what Keep watch sends", () => {
    const [direct, scheduled, unavailable] = parseWakeChoices({ apps, shortestRepeat: 30 }).apps;

    it("is nothing until the job and the person’s own most a day are there: nothing is filled in for them", () => {
        expect(wakeRequest(direct, emptyWakeForm(), "Asia/Kuwait")).toBeNull();
        expect(wakeRequest(direct, { ...emptyWakeForm(), words: "Draft a reply" }, "Asia/Kuwait")).toBeNull();
        for (const maxPerDay of ["0", "-1", "1.5", "many"])
            expect(wakeRequest(direct, { ...emptyWakeForm(), words: "x", maxPerDay }, "Asia/Kuwait")).toBeNull();
        expect(wakeRequest(direct, { ...emptyWakeForm(), words: " Draft a reply ", maxPerDay: "7" }, "Asia/Kuwait"))
            // only these: no permission is sent
            .toEqual({
                serverId: "s1",
                event: "NEW_MESSAGE",
                words: "Draft a reply",
                maxPerDay: 7,
                timeZone: "Asia/Kuwait",
            });
    });

    it("says how often for an App that is checked, and nothing for one that has nothing to watch", () => {
        const form = { ...emptyWakeForm(), words: "Look" };
        expect(wakeRequest(scheduled, form, "Asia/Kuwait")).toBeNull();
        expect(wakeRequest(scheduled, { ...form, time: "09:00" }, "Asia/Kuwait")).toMatchObject({
            event: null,
            cadence: { type: "daily", time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] },
        });
        expect(wakeRequest(scheduled, { ...form, often: "every", hours: "3" }, "Asia/Kuwait")).toMatchObject({
            cadence: { type: "every", minutes: 180 },
        });
        expect(wakeRequest(unavailable, { ...form, maxPerDay: "3", time: "09:00" }, "Asia/Kuwait")).toBeNull();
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

describe("the sheet and the row", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        game.getBrickWake.mockResolvedValue({ apps, shortestRepeat: 30 });
        game.makeBrickWake.mockResolvedValue({ item: {} });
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
    async function type(id: string, value: string) {
        const field = all(id)[0] as HTMLInputElement;
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
    }

    it("shows what each App can honestly do, then the job, the choices already made and keeps watch", async () => {
        const kept = vi.fn();
        part = new WakeSheet({ target, props: { isOpen: true, botId: BOT, name: "Atlas", onKept: kept } });
        await settle();
        expect(text()).toContain("Wake Atlas when");
        const rows = all("wakeApp");
        expect(rows.map((row) => row.getAttribute("data-delivery"))).toEqual(["direct", "scheduled", "unavailable"]);
        expect(text(rows[0])).toContain("Arrives directly");
        expect(text(rows[1])).toContain("It can't tell me at once. I look at the times you set.");
        expect(text(rows[2])).toContain("This App has nothing I can watch.");
        expect((rows[2] as HTMLButtonElement).disabled).toBe(true);
        expect((all("wakeNext")[0] as HTMLButtonElement).disabled).toBe(true);
        await press("wakeApp", 0);
        await press("wakeNext");
        expect(text()).toContain("When something arrives in Shop Inbox");
        expect(text(all("wakeMay")[0])).toContain("Make something new Asks first");
        expect(text()).toContain("Waking Atlas does not change them.");
        expect(text()).toContain("it also asks before it makes, sends or deletes anything");
        expect(text()).toContain("It can't give Atlas a new job.");
        expect(text(all("wakeArrivalUse")[0])).toBe("Every arrival also counts as App use.");
        expect((all("wakeKeep")[0] as HTMLButtonElement).disabled).toBe(true);
        await type("wakeWords", "Find the order it is about and draft a reply for me.");
        await type("wakeMax", "12");
        await press("wakeKeep");
        expect(game.makeBrickWake).toHaveBeenCalledWith(
            BOT,
            expect.objectContaining({ serverId: "s1", event: "NEW_MESSAGE", maxPerDay: 12 })
        );
        expect(kept).toHaveBeenCalled();
        expect(game.closeModal).toHaveBeenCalled();
    });

    it("says what went wrong and stays open", async () => {
        game.makeBrickWake.mockRejectedValue(Object.assign(new Error("no"), { code: "too_many" }));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        part = new WakeSheet({ target, props: { isOpen: true, botId: BOT, name: "Atlas" } });
        await settle();
        await press("wakeApp", 0);
        await press("wakeNext");
        await type("wakeWords", "x");
        await type("wakeMax", "1");
        await press("wakeKeep");
        expect(game.warn).toHaveBeenCalledWith("That's the most goals and tasks at once. Finish or remove one first.");
        expect(game.closeModal).not.toHaveBeenCalled();
    });

    it("says nothing was kept when App use is used up", async () => {
        game.makeBrickWake.mockRejectedValue(Object.assign(new Error("no"), { code: "no_room" }));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        part = new WakeSheet({ target, props: { isOpen: true, botId: BOT, name: "Atlas" } });
        await settle();
        await press("wakeApp", 0);
        await press("wakeNext");
        await type("wakeWords", "x");
        await type("wakeMax", "1");
        await press("wakeKeep");
        expect(game.warn).toHaveBeenCalledWith("App use is used up for now, so nothing was changed. Try again later.");
        expect(game.closeModal).not.toHaveBeenCalled();
    });

    it("shows a wake in the list with its most a day, changes it, and disconnects it in one tap", async () => {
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
        game.setBrickWakeMax.mockResolvedValue({ item: {} });
        part = new BrickGoalsGroup({
            target,
            props: { botId: BOT, name: "Atlas", open: true, onToggle: () => undefined },
        });
        await settle();
        expect(text()).toContain("When it arrives in Shop Inbox · up to 20 a day · by you");
        expect(all("goalPause")).toHaveLength(0);
        expect(text(all("goalsWake")[0])).toBe("Wake Atlas when something arrives");
        await press("wakeChangeMax");
        await type("wakeNewMax", "5");
        await press("wakeSaveMax");
        expect(game.setBrickWakeMax).toHaveBeenCalledWith(BOT, "w1", 5);
        await press("wakeDisconnect");
        expect(game.tapBrickItem).toHaveBeenCalledWith(BOT, "w1", "delete");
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
