import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable } from "svelte/store";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

import BotStepsLine from "../BotStepsLine.svelte";
import type { BotStep, BotSteps } from "../BotSteps";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";

/**
 * The folded summary of an answered reply that had a call that didn't work (universe-ux #59, revision 2 + gpt.'s R1):
 * the overall red X is only for a reply that really stopped. Real words, real icons: nothing here is mocked but svelte.
 */
const read: BotStep = { doing: "Reading", done: "Read a page", state: "done", again: false };
const failedStep: BotStep = {
    doing: "Making a song",
    done: "Used Make a song",
    note: "Daily limit reached",
    state: "failed",
    again: false,
};
const awaiting: BotStep = {
    doing: "Updating",
    done: "Used Update a draft",
    note: "Waiting for your OK. Nothing ran yet",
    state: "waiting",
    again: false,
};
const noAnswer: BotStep = {
    doing: "Sending",
    done: "Used Send a note",
    note: "No answer. May have finished",
    state: "unknown",
    again: false,
};

/** Answered + 1 failed + 1 awaiting approval, the fixture of the rule. */
const fixture: BotSteps = { state: "done", line: "Read 1 page", startedAt: 0, steps: [read, failedStep, awaiting] };

describe.each([
    { locale: "en-US" as const, failedWords: "1 step didn't work", waitingWords: "1 waiting for your OK" },
    { locale: "ar-SA" as const, failedWords: "1 خطوة لم تنجح", waitingWords: "1 تنتظر موافقتك" },
])("the folded summary of an answered reply with a failed call ($locale)", ({ locale, failedWords, waitingWords }) => {
    let target: HTMLElement;
    let component: { $destroy(): void } | undefined;

    beforeAll(() => {
        loadLocale(locale);
    });
    beforeEach(() => {
        setLocale(locale);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
    });

    function mount(steps: BotSteps) {
        component = new BotStepsLine({ target, props: { steps: readable<BotSteps | undefined>(steps) } });
    }
    const summaryIcon = () => target.querySelector('[data-testid="botStepsSummary"] svg')?.outerHTML;

    it("says how many steps didn't work in neutral words, with no red anywhere while folded", () => {
        mount(fixture);
        const summary = target.querySelector('[data-testid="botStepsSummary"]')!;
        expect(summary.textContent).toContain(failedWords);
        expect(summary.textContent).toContain(waitingWords);
        expect(target.querySelector(".bad")).toBeNull();
        expect(target.querySelector(".bot-steps-icon.bad")).toBeNull();
    });

    it("keeps the red X on the call that failed, with its reason, once opened", async () => {
        mount(fixture);
        target.querySelector<HTMLButtonElement>('[data-testid="botStepsSummary"]')!.click();
        await tick();
        const items = [...target.querySelectorAll('[data-testid="botStepsList"] [data-testid="botStepItem"]')];
        expect(items).toHaveLength(3);
        expect(items[0].querySelector(".bot-steps-icon.bad")).toBeNull();
        expect(items[1].querySelector(".bot-steps-icon.bad")).not.toBeNull();
        expect(items[1].textContent).toContain("Daily limit reached");
        expect(items[2].querySelector(".bot-steps-icon.bad")).toBeNull();
    });

    it("shows a grey check, not a red X, when nothing else is waiting or unanswered", () => {
        mount({ ...fixture, steps: [read, failedStep] });
        const summary = target.querySelector('[data-testid="botStepsSummary"]')!;
        expect(summary.textContent).toContain(failedWords);
        expect(target.querySelector(".bot-steps-icon.bad")).toBeNull();
        const withFailure = summaryIcon();
        component!.$destroy();
        mount({ ...fixture, steps: [read, { ...read, done: "Read another page" }] });
        // The same check an all-done reply gets
        expect(summaryIcon()).toBe(withFailure);
    });
});

describe("the folded summary keeps its other marks", () => {
    let target: HTMLElement;
    let component: { $destroy(): void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
    });
    beforeEach(() => {
        setLocale("en-US");
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
        vi.useRealTimers();
    });

    function mount(steps: BotSteps) {
        component = new BotStepsLine({ target, props: { steps: readable<BotSteps | undefined>(steps) } });
    }
    const summary = () => target.querySelector('[data-testid="botStepsSummary"]')!;
    const iconOf = () => summary().querySelector("svg")!.outerHTML;

    it("shows the red X and 'Stopped' when the reply really stopped", () => {
        mount({ state: "stopped", line: "Read 1 page", startedAt: 0, steps: [read, failedStep] });
        expect(summary().querySelector(".bot-steps-icon.bad")).not.toBeNull();
        expect(summary().textContent).toContain("Stopped");
        expect(summary().querySelector(".bad")).not.toBeNull();
    });

    it("keeps the clock while a card waits for an OK, and the question mark for no answer", () => {
        mount({ ...fixture, steps: [read, awaiting] });
        const clock = iconOf();
        component!.$destroy();
        mount({ ...fixture, steps: [read, noAnswer] });
        const question = iconOf();
        component!.$destroy();
        mount({ ...fixture, steps: [read, failedStep, awaiting] });
        // A failed call does not take over the mark of a reply that waits for an OK
        expect(iconOf()).toBe(clock);
        expect(clock).not.toBe(question);
        expect(summary().querySelector(".bot-steps-icon.bad")).toBeNull();
        component!.$destroy();
        mount({ ...fixture, steps: [read, failedStep, noAnswer] });
        expect(iconOf()).toBe(question);
        expect(summary().textContent).toContain("1 no answer");
    });

    it("shows a line that was never closed (stale) as grey, with no red", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
        const startedAt = Date.now() - 2 * 60 * 60 * 1000;
        mount({ state: "working", line: "Using a tool", startedAt, steps: [read, failedStep] });
        expect(target.querySelector(".bot-steps-icon.bad")).toBeNull();
        expect(summary().querySelector(".bad")).toBeNull();
        expect(summary().textContent).toContain("Stopped");
    });
});
