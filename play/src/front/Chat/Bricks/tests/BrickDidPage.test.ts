import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickDid: vi.fn<(brickId: string, before?: string) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
    showInBrickChat: vi.fn<(brickId: string, eventId: string) => Promise<boolean>>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the page reads on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { getBrickDid: game.getBrickDid },
}));
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});
vi.mock("../../../Stores/MapEditorStore", async () => {
    const store = await import("svelte/store");
    return { mapEditorVisibilityStore: store.writable(false) };
});
// What a link in a report does in the game is the chat's own, tested with the chat
vi.mock("../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: () => undefined }));
vi.mock("../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: () => ({ kind: "web" }) }));
vi.mock("../BrickChat", () => ({ showInBrickChat: game.showInBrickChat }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickDidPage from "../BrickDidPage.svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const run = (over: Record<string, unknown> = {}) => ({
    runId: "r1",
    itemId: "i1",
    brickId: BOT,
    words: "Morning briefing",
    kind: "schedule",
    dueAt: "2026-11-16T04:30:00.000Z",
    finishedAt: "2026-11-16T04:31:00.000Z",
    state: "done",
    outcome: "quiet",
    result: null,
    error: null,
    late: false,
    fresh: false,
    ...over,
});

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

describe("Everything Brick did page (#2002, mock t-5-closed)", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;
    const onBack = vi.fn<() => void>();

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        page?.$destroy();
        page = undefined;
        target.remove();
    });

    const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = (el: Element | null = target) =>
        (el?.textContent ?? "").replace(new RegExp("[\\u202f\\u00a0]", "g"), " ").replace(/\s+/g, " ").trim();
    async function show(first: unknown) {
        game.getBrickDid.mockResolvedValueOnce(first);
        page = new BrickDidPage({ target, props: { botId: BOT, name: "Brick", onBack } });
        await settle();
    }

    const report = () => byId("brickDidReport");

    it("lists each run newest first, a tap opens its report and Back returns to the list", async () => {
        await show({
            runs: [
                run({ runId: "r2", words: "Check my visa status", state: "failed", error: "The site did not answer" }),
                run({ runId: "r1", outcome: "spoke", result: "Sent you the **briefing**" }),
                run({ runId: "r0" }),
            ],
            next: null,
        });
        expect(game.getBrickDid).toHaveBeenCalledWith(BOT);
        expect(text(byId("brickDidPage"))).toMatch(/^Everything Brick did/);
        const rows = all("brickDidRun");
        expect(rows.map((one) => one.dataset.state)).toEqual(["failed", "done", "done"]);
        expect(rows.map((one) => text(one.querySelector(".bkg-t")))).toEqual([
            "Check my visa status",
            "Morning briefing",
            "Morning briefing",
        ]);
        expect(text(rows[0])).toContain("The site did not answer");
        expect(text(rows[0])).toContain("Didn't work ·");
        expect(text(rows[1])).toContain("Sent you the briefing");
        // A quiet run with nothing more to see is not a button
        expect(rows.map((one) => one.tagName)).toEqual(["BUTTON", "BUTTON", "DIV"]);
        expect(report()).toBeNull();

        rows[1].click();
        await settle();
        expect(text(report()?.querySelector("h2") ?? null)).toBe("Morning briefing");
        expect(report()?.querySelector("strong")?.textContent).toBe("briefing");
        expect(all("brickDidRun")).toHaveLength(3);

        target.querySelector<HTMLButtonElement>('[aria-label="Back to the list"]')?.click();
        await settle();
        expect(report()).toBeNull();
        expect(onBack).not.toHaveBeenCalled();
        expect(all("brickDidRun")[1]).toBe(rows[1]);
    });

    it("says it ran late and that the person was told, and opens the chat at its message", async () => {
        const today = new Date();
        today.setHours(8, 20, 0, 0);
        const due = new Date(today);
        due.setHours(8, 0, 0, 0);
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        yesterday.setHours(7, 30, 0, 0);
        await show({
            runs: [
                run({
                    runId: "a",
                    finishedAt: today.toISOString(),
                    dueAt: due.toISOString(),
                    late: true,
                    kind: "watch",
                }),
                run({
                    runId: "b",
                    finishedAt: yesterday.toISOString(),
                    state: "failed",
                    error: "Your calendar didn't answer.",
                    told: true,
                    eventId: "$told",
                }),
            ],
            next: null,
        });
        const lines = all("brickDidRun").map((one) => text(one.querySelector(".bkg-cn")));
        expect(lines).toEqual([
            "Nothing to report · Today, 8:20 AM · Late (due 8:00 AM)",
            "Didn't work · Yesterday, 7:30 AM · I told you in chat",
        ]);
        // Only a run that left a message can be seen in the chat
        all("brickDidRun")[1].click();
        await settle();
        expect(text(report())).toContain("What went wrong");
        game.showInBrickChat.mockResolvedValueOnce(true);
        byId("brickDidSeeInChat")?.click();
        await settle();
        expect(game.showInBrickChat).toHaveBeenCalledWith(BOT, "$told");
        expect(game.warn).not.toHaveBeenCalled();
        game.showInBrickChat.mockResolvedValueOnce(false);
        byId("brickDidSeeInChat")?.click();
        await settle();
        expect(game.warn).toHaveBeenCalledWith("Couldn't find that message in the chat.");
    });

    it("copies the report as written, keeps the rest of a long task, and loads nothing from outside", async () => {
        const writeText = vi.fn<(words: string) => Promise<void>>().mockResolvedValue(undefined);
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        try {
            const result = "Done.\n\n![a chart](https://example.com/chart.png)\n\n<img src=https://example.com/x.gif>";
            await show({ runs: [run({ words: "Seedlings\nWater the north bench", result })], next: null });
            all("brickDidRun")[0].click();
            await settle();
            expect(report()?.querySelector("img")).toBeNull();
            expect(report()?.querySelector('a[href="https://example.com/chart.png"]')?.textContent).toBe("a chart");
            expect(text(report())).toContain("Water the north bench");
            byId("brickDidCopy")?.click();
            await settle();
            expect(writeText).toHaveBeenCalledWith(result);
            expect(text(byId("brickDidCopy"))).toBe("Copied");
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("says Copied only on the report that was copied, not the one opened while the copy was on its way", async () => {
        let done: () => void = () => {};
        const writeText = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    done = resolve;
                })
        );
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        try {
            await show({
                runs: [run({ runId: "a", result: "First" }), run({ runId: "b", result: "Second" })],
                next: null,
            });
            all("brickDidRun")[0].click();
            await settle();
            byId("brickDidCopy")?.click();
            target.querySelector<HTMLButtonElement>('[aria-label="Back to the list"]')?.click();
            await settle();
            all("brickDidRun")[1].click();
            await settle();
            done();
            await settle();
            expect(text(byId("brickDidCopy"))).toBe("Copy");
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("heads a row with a chosen title, else the task's first line, and keeps untrusted text as text", async () => {
        const words = "<b>Greenhouse</b> check\nsecond line";
        await show({
            runs: [
                run({ title: "  Seedlings  ", words }),
                run({ runId: "r2", words }),
                run({ runId: "r3", words: "" }),
            ],
        });
        const rows = all("brickDidRun");
        expect(rows.map((one) => text(one.querySelector(".bkg-t")))).toEqual([
            "Seedlings",
            "<b>Greenhouse</b> check",
            "Scheduled check",
        ]);
        expect(rows[1].querySelector("b")).toBeNull();
    });

    it("shows Arabic status words", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            await show({ runs: [run({ kind: "reminder", outcome: "waiting", words: "تجربة" })] });
            expect(text(all("brickDidRun")[0])).toMatch(/^تجربة.*بحاجة إليك/);
        } finally {
            setLocale("en-US");
        }
    });

    it("shows more when Orbit has older runs, and says when it could not read them", async () => {
        await show({ runs: [run({ runId: "r2" })], next: "cursor-1" });
        game.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1", words: "Older one" })], next: null });
        const first = all("brickDidRun")[0];
        byId("brickDidMore")?.click();
        await settle();
        expect(all("brickDidRun")[0]).toBe(first);
        expect(game.getBrickDid).toHaveBeenLastCalledWith(BOT, "cursor-1");
        expect(all("brickDidRun")).toHaveLength(2);
        expect(byId("brickDidMore")).toBeNull();
        page?.$destroy();
        target.innerHTML = "";
        await show({ runs: [run()], next: "cursor-2" });
        game.getBrickDid.mockRejectedValueOnce(new Error("offline"));
        byId("brickDidMore")?.click();
        await settle();
        expect(game.warn).toHaveBeenCalledWith("Couldn't read what Brick did. Try again.");
        expect(all("brickDidRun")).toHaveLength(1);
    });

    it("still offers More when the first page held only runs that could not be read but Orbit has older ones", async () => {
        await show({ runs: [{ runId: "", state: "nonsense" }], next: "cursor-1" });
        expect(all("brickDidRun")).toHaveLength(0);
        expect(byId("brickDidNone")).not.toBeNull();
        expect(byId("brickDidMore")).not.toBeNull();
        game.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1", words: "Older one" })], next: null });
        byId("brickDidMore")?.click();
        await settle();
        expect(game.getBrickDid).toHaveBeenLastCalledWith(BOT, "cursor-1");
        expect(all("brickDidRun")).toHaveLength(1);
        expect(byId("brickDidNone")).toBeNull();
        expect(byId("brickDidMore")).toBeNull();
    });

    it("says what it shows when there are no runs, and offers Try again when it cannot read", async () => {
        await show({ runs: [], next: null });
        expect(text(byId("brickDidNone"))).toBe(
            "Nothing yet. Each time Brick runs something by itself, it shows here with its result."
        );
        page?.$destroy();
        target.innerHTML = "";
        game.getBrickDid.mockRejectedValueOnce(new Error("offline"));
        page = new BrickDidPage({ target, props: { botId: BOT, name: "Brick", onBack } });
        await settle();
        expect(text(byId("brickDidFailed"))).toBe("Couldn't read what Brick did. Try again.");
        game.getBrickDid.mockResolvedValueOnce({ runs: [run()], next: null });
        byId("brickDidRetry")?.click();
        await settle();
        expect(all("brickDidRun")).toHaveLength(1);
    });
});
