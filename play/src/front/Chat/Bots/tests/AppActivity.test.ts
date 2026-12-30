import { afterEach, describe, expect, it, vi } from "vitest";
import { get, readable, writable } from "svelte/store";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { parseUsage } from "../../Bricks/Usage";
import { APP_OWNER, ownerSender, readResearch, shareOfMonth } from "../AppActivity";
import { parseBotSteps, readBotSteps } from "../BotSteps";
import BotStepsLine from "../BotStepsLine.svelte";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});
vi.mock("../../../../i18n/i18n-svelte", () => {
    const deep = (): unknown => new Proxy(() => "", { get: () => deep() });
    return { LL: readable(deep()), default: readable(deep()), locale: readable("en-US") };
});

const bot = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const viewer = "@viewer:matrix.test";
const receipt = "act_test";
const step = { doing: "Searching", done: "Web search", state: "done" };
const failed = { ...step, state: "failed", research: { kind: "sources", payer: "credit", receipt } };
const web = { ...step, research: { kind: "web", payer: "credit", receipt, fallback: true } };
const field = { v: 1, state: "done", line: "Search", steps: [failed, web] };
const event = { msgtype: "m.notice", "universe.steps": field };

function usage(task = {}, apps = {}) {
    return parseUsage({
        version: Date.parse("2026-12-18T12:00:00Z"),
        chat: { unavailable: true },
        apps: {
            kind: "monthly",
            totalMicros: 1000000,
            availableMicros: 500000,
            renewsAt: "2027-01-01T00:00:00Z",
            ...apps,
        },
        activity: [
            {
                id: receipt,
                title: "Web search",
                state: "done",
                outcome: "done",
                category: "apps",
                payer: "you",
                at: "2026-12-18T12:00:00Z",
                spentMicros: 18500,
                ...task,
            },
        ],
    });
}

describe("the owner's research line", () => {
    const target = document.createElement("div");
    let component: { $destroy(): void } | undefined;
    afterEach(() => {
        component?.$destroy();
        component = undefined;
    });
    function mount(content: Record<string, unknown> = event) {
        const sender = writable<string | undefined>(bot);
        const owner = {
            sender,
            usage: readable(usage()),
            failed: writable(false),
            refresh: vi.fn(async () => {}),
            open: vi.fn(),
            useOwn: vi.fn(),
        };
        component = new BotStepsLine({
            target,
            props: { steps: readable(readBotSteps(bot, content)) },
            context: new Map([[APP_OWNER, owner]]),
        });
        return owner;
    }
    it("shows both searches and why, gets the owner's Usage on tap and links to the same task", async () => {
        const owner = mount();
        expect(target.textContent).toContain("Source search · Web search");
        expect(target.textContent).toContain("The first App failed");
        expect(target.textContent).toContain("Universe credit");
        expect(target.textContent).not.toContain("%");
        expect(owner.refresh).not.toHaveBeenCalled();
        target.querySelector<HTMLButtonElement>('[data-testid="appActivityToggle"]')!.click();
        await tick();
        await tick();
        expect(owner.refresh).toHaveBeenCalledOnce();
        expect(target.textContent).toContain("1.85%");
        expect(target.textContent).not.toContain("$");
        target.querySelector<HTMLButtonElement>(".link")!.click();
        expect(owner.open).toHaveBeenCalledWith({ receiptId: receipt });
        // Paid from Universe credit: their own account of a search App is one tap away, and it opens the Search Apps list
        expect(owner.useOwn).not.toHaveBeenCalled();
        target.querySelector<HTMLButtonElement>('[data-testid="appActivityUseOwn"]')!.click();
        expect(owner.useOwn).toHaveBeenCalledOnce();
        expect(target.textContent).toContain("Use my own account");
        owner.failed.set(true);
        await tick();
        expect(target.textContent).not.toContain("%");
        expect(target.textContent).toContain("Try again");
        owner.sender.set(undefined);
        await tick();
        expect(target.querySelector('[data-testid="appActivity"]')).toBeNull();
    });
    it("does not request a receipt for a personal search", async () => {
        const own = { ...web, research: { kind: "web", payer: "own" } };
        const owner = mount({ ...event, "universe.steps": { ...field, steps: [own] } });
        target.querySelector<HTMLButtonElement>('[data-testid="appActivityToggle"]')!.click();
        await tick();
        expect(target.textContent).toContain("Your own account");
        expect(owner.refresh).not.toHaveBeenCalled();
        expect(target.textContent).not.toContain("%");
        // Already on their own account: nothing to switch to
        expect(target.querySelector('[data-testid="appActivityUseOwn"]')).toBeNull();
    });
    it("rejects invented values and destination links, and strips research from copies", () => {
        expect(readResearch({ ...web.research, spentMicros: 1 })).toBeUndefined();
        expect(readResearch({ ...web.research, receipt: "../abc" })).toBeUndefined();
        expect(readResearch({ ...web.research, payer: "own" })).toBeUndefined();
        expect(readResearch({ ...web.research, kind: "other" })).toBeUndefined();
        expect(parseBotSteps(field)?.steps[0].research).toBeUndefined();
        for (const flag of ["universe.forwarded", "universe.answered_nearby", "universe.guest_chat"]) {
            expect(readBotSteps(bot, { ...event, [flag]: true })?.steps[0].research).toBeUndefined();
        }
    });
    it("checks an active joined pair and hides on invite or leaving", () => {
        const third = writable("leave");
        const joined = writable("join");
        const members = [
            { id: viewer, membership: joined },
            { id: bot, membership: readable("join") },
            { id: "other", membership: third },
        ];
        const own = new Map([[bot, {}]]);
        const sender = ownerSender(true, viewer, members, own);
        expect(get(ownerSender(false, viewer, members, own))).toBeUndefined();
        expect(get(ownerSender(true, viewer, members, new Map()))).toBeUndefined();
        expect(get(sender)).toBe(bot);
        third.set("invite");
        expect(get(sender)).toBeUndefined();
        third.set("join");
        expect(get(sender)).toBeUndefined();
        third.set("leave");
        joined.set("leave");
        expect(get(sender)).toBeUndefined();
    });
    it("uses unrounded Usage values and locale, and discards unverified or mismatched shares", () => {
        expect(shareOfMonth(usage(), receipt, "ar-SA")).toContain("١٫٨٥");
        expect(shareOfMonth(usage(), "other", "en-US")).toBeUndefined();
        for (const task of [
            { category: "computer" },
            { state: "refunded" },
            { outcome: "failed" },
            { payer: "sponsor" },
            { payer: "universe" },
            { spentMicros: null },
            { refundPendingMicros: 1 },
            { at: "2026-11-30T23:59:59Z" },
        ]) {
            expect(shareOfMonth(usage(task), receipt, "en-US")).toBeUndefined();
        }
        for (const apps of [{ unavailable: true }, { kind: "oneoff" }, { totalMicros: 0 }, { renewsAt: null }]) {
            expect(shareOfMonth(usage({}, apps), receipt, "en-US")).toBeUndefined();
        }
    });
});
