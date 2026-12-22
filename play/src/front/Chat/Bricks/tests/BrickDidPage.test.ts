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

    it("lists each run newest first and keeps the full task and failure behind a tap", async () => {
        await show({
            runs: [
                run({ runId: "r2", words: "Check my visa status", state: "failed", error: "The site did not answer" }),
                run({ runId: "r1", outcome: "spoke", result: "Sent you the briefing" }),
            ],
            next: null,
        });
        expect(game.getBrickDid).toHaveBeenCalledWith(BOT);
        expect(text(byId("brickDidPage"))).toMatch(/^Everything Brick did/);
        const rows = all("brickDidRun");
        expect(rows.map((one) => one.dataset.state)).toEqual(["failed", "done"]);
        const first = rows[0].querySelector("summary");
        expect(text(first)).toMatch(/^Scheduled check.* · Didn't work: The site did not answer$/);
        expect(text(first)).not.toContain("Check my visa");
        expect(text(rows[1].querySelector("summary"))).toMatch(/^Scheduled check.* · Told you$/);
        expect(rows[0].hasAttribute("open")).toBe(false);
        first?.click();
        expect(rows[0].hasAttribute("open")).toBe(true);
        expect(text(rows[0])).toContain("The site did not answer");
        expect(text(rows[0])).toContain("Check my visa status");
        expect(text(rows[1])).toContain("Sent you the briefing");
        expect(rows[1].hasAttribute("open")).toBe(false);
        first?.click();
        expect(rows[0].hasAttribute("open")).toBe(false);
        expect(byId("brickDidMore")).toBeNull();
    });

    it("sits each run under its day, says it ran late and that the person was told, and opens the chat at its message", async () => {
        const today = new Date();
        today.setHours(8, 20, 0, 0);
        const due = new Date(today);
        due.setHours(8, 0, 0, 0);
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        yesterday.setHours(7, 30, 0, 0);
        const long =
            "The calendar server closed the connection before it sent anything back, three times in a row today";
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
                run({ runId: "c", finishedAt: yesterday.toISOString(), state: "failed", error: long }),
            ],
            next: null,
        });
        expect(text(byId("brickDidLead"))).toBe(
            "Each time Brick worked on its own, newest first. Tap one to see it, here and in the chat."
        );
        expect(all("brickDidDay").map((one) => text(one))).toEqual(["Today", "Yesterday"]);
        const lines = all("brickDidRun").map((one) => text(one.querySelector("summary .bkg-cn")));
        expect(lines).toEqual([
            "8:20 AM · Late (due 8:00 AM) · No change, nothing sent",
            "7:30 AM · Didn't work: Your calendar didn't answer. I told you in chat",
            "7:30 AM · Didn't work",
        ]);
        // Only a run that left a message can be seen in the chat
        expect(all("brickDidSeeInChat")).toHaveLength(1);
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

    it("uses only an explicit title or a translated kind and keeps untrusted text as text", async () => {
        const words = "Greenhouse check ".repeat(12);
        const result = "<strong>Sample</strong>\n\n" + "notes ".repeat(24);
        await show({
            runs: [
                run({ title: "  Seedlings  ", words, result }),
                run({ runId: "r2", title: "  ", kind: "reminder", words }),
                run({ runId: "r3", title: {}, kind: "watch", words }),
                run({ runId: "r4", kind: "goal", words }),
            ],
        });
        const rows = all("brickDidRun");
        expect(rows.map((one) => text(one.querySelector("summary .bkg-t")))).toEqual([
            "Seedlings",
            "Reminder",
            "Watch",
            "Goal",
        ]);
        expect(rows.every((one) => !text(one.querySelector("summary")).includes("Greenhouse"))).toBe(true);
        expect(rows[0].querySelector("strong")).toBeNull();
        expect(rows[0].textContent).toContain(result.trim());
        expect(rows[0].textContent).toContain(words.trim());
    });

    it("shows an Arabic label and status for a run without a title", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            await show({ runs: [run({ kind: "reminder", outcome: "waiting", words: "تجربة" })] });
            const heading = text(all("brickDidRun")[0].querySelector("summary"));
            expect(heading).toMatch(/^تذكير.*بانتظار ردك$/);
            expect(heading).not.toContain("تجربة");
        } finally {
            setLocale("en-US");
        }
    });

    it("shows more when Orbit has older runs, and says when it could not read them", async () => {
        await show({ runs: [run({ runId: "r2" })], next: "cursor-1" });
        game.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1", words: "Older one" })], next: null });
        const first = all("brickDidRun")[0];
        first.querySelector("summary")?.click();
        byId("brickDidMore")?.click();
        await settle();
        expect(all("brickDidRun")[0]).toBe(first);
        expect(first.hasAttribute("open")).toBe(true);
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
