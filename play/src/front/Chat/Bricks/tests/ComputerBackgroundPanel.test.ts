import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Watch while the step in hand has no browser page (game #2170, Watch mock approved 16 Dec): the blank screen is covered by "Background activity", the last
 * step the computer reported and when, or by "No current progress." when it reported none. Only while the job runs and the person only watches, and only when
 * Orbit's Activity says so: an Orbit that does not say leaves the screen as it always was.
 */
const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    brickComputerAction: vi.fn<(brickId: string, action: string) => Promise<unknown>>(),
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
    dismissBrickComputerNotice: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickScreen from "../Computer/BrickScreen.svelte";
import { loadBrickComputer, loadJobActivity } from "../Computer/BrickComputerStore";
import arabic from "../../../../i18n/ar-SA/chat";
import {
    latestStepOf,
    parseJobBackground,
    parseJobBackgroundAt,
    parseJobBackgroundStep,
} from "../Computer/BrickComputer";

const BRICK = "5a1e0c9d-1111-4222-8333-123412341234";
const brick = { id: BRICK, name: "Taxi Brick" };
const computer = (jobOver: Record<string, unknown> = {}) => ({
    computer: {
        available: true,
        on: true,
        machine: "working",
        job: {
            id: "j1",
            title: "Lagoon flyover",
            status: "running",
            stepDone: 2,
            stepTotal: 5,
            stepLabel: "Rendering the sunset",
            control: "brick",
            ...jobOver,
        },
        queued: [],
        month: { leftFraction: 0.8, unlimited: false, endsAt: "2026-12-31T00:00:00.000Z" },
        files: { bytes: 0, savedAt: null },
    },
});
const AT = "2026-12-17T14:18:00.000Z";
const activity = (
    background: boolean | undefined,
    steps: Array<Record<string, unknown>> = [],
    backgroundAt?: string,
    backgroundStep?: string
) => ({
    job: {
        id: "j1",
        title: "Lagoon flyover",
        status: "running",
        ...(background === undefined ? {} : { background }),
        ...(backgroundAt === undefined ? {} : { backgroundAt }),
        ...(backgroundStep === undefined ? {} : { backgroundStep }),
    },
    steps,
});
const step = (seq: number, label: string, at = AT, kind = "step") => ({ seq, label, at, kind, detail: null });

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
}

describe("Background activity in Watch (#2170)", () => {
    let target: HTMLElement;
    let piece: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.screenTicketForBrick.mockResolvedValue(null);
    });
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
        target.remove();
        vi.restoreAllMocks();
    });

    const panel = () => target.querySelector<HTMLElement>('[data-testid="brickScreenBackground"]');
    const words = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";

    async function open(read: unknown, activityAnswer: unknown) {
        game.getBrickComputer.mockResolvedValue(read);
        game.getBrickComputerJobActivity.mockResolvedValue(activityAnswer);
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: vi.fn() } });
        await settle();
    }

    it("names the last step and when it was reported, over the screen, when the step has no browser page", async () => {
        await open(
            computer(),
            activity(true, [step(1, "Opening the site", "2026-12-17T14:10:00.000Z"), step(2, "Rendering the sunset")])
        );
        expect(panel()).not.toBeNull();
        expect(words(panel())).toContain("Background activity");
        expect(words(panel())).toContain("Rendering the sunset");
        expect(words(panel())).not.toContain("Opening the site");
        expect(words(target.querySelector('[data-testid="brickScreenBackgroundAt"]'))).toMatch(
            /^Last update at \d{1,2}:\d{2}/
        );
        // The screen stays connected under it, and the buttons are the same
        expect(target.querySelector('[data-testid="brickScreenView"]')).not.toBeNull();
        expect(target.querySelector('[data-testid="brickScreenStop"]')).not.toBeNull();
    });

    it("says the time of the last report, not of the last new step: the same step again adds no step", async () => {
        const clock = (at: string) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        const stepAt = "2026-12-17T14:10:00.000Z";
        const reportAt = "2026-12-17T15:42:00.000Z";
        await open(computer(), activity(true, [step(1, "Working on the computer", stepAt)], reportAt));
        expect(words(target.querySelector('[data-testid="brickScreenBackgroundAt"]'))).toBe(
            `Last update at ${clock(reportAt)}`
        );
        // An Orbit that does not say when it last reported: the time of the latest step, as before
        piece?.$destroy();
        piece = undefined;
        await open(computer(), activity(true, [step(1, "Working on the computer", stepAt)]));
        expect(words(target.querySelector('[data-testid="brickScreenBackgroundAt"]'))).toBe(
            `Last update at ${clock(stepAt)}`
        );
    });

    it("has Arabic words for the three lines, with the time still filled in", () => {
        const ar = (arabic as unknown as { brick: { computer: Record<string, string> } }).brick.computer;
        for (const key of ["screenBackground", "screenBackgroundAt", "screenBackgroundNone"])
            expect([key, /[\u0600-\u06FF]/.test(ar[key] ?? "")]).toEqual([key, true]);
        expect(ar.screenBackgroundAt).toContain("{time}");
    });

    it("names the step of the last report with its time when that step has no line in the list yet, never the step before it", async () => {
        const reportAt = "2026-12-17T15:42:00.000Z";
        await open(
            computer(),
            activity(
                true,
                [step(1, "Opening the form", "2026-12-17T14:10:00.000Z")],
                reportAt,
                "Working on the computer"
            )
        );
        expect(words(target.querySelector('[data-testid="brickScreenBackgroundStep"]'))).toBe(
            "Working on the computer"
        );
        expect(words(panel())).not.toContain("Opening the form");
        expect(words(target.querySelector('[data-testid="brickScreenBackgroundAt"]'))).toBe(
            `Last update at ${new Date(reportAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`
        );
    });

    it("says No current progress when the computer has reported no step, never a step of its own", async () => {
        await open(computer(), activity(true, [step(1, "You asked it to hurry", AT, "note")]));
        expect(words(panel())).toContain("Background activity");
        expect(words(panel())).toContain("No current progress.");
        expect(target.querySelector('[data-testid="brickScreenBackgroundAt"]')).toBeNull();
    });

    it("shows nothing over the screen when the step has a browser page, or Orbit does not say", async () => {
        await open(computer(), activity(false, [step(1, "Opening the site")]));
        expect(panel()).toBeNull();
        piece?.$destroy();
        piece = undefined;
        await open(computer(), activity(undefined, [step(1, "Opening the site")]));
        expect(panel()).toBeNull();
    });

    it("goes away when a later read says the step has a page again, and comes back when it has none", async () => {
        await open(computer(), activity(true, [step(1, "Rendering the sunset")]));
        expect(panel()).not.toBeNull();
        game.getBrickComputerJobActivity.mockResolvedValue(
            activity(false, [step(1, "Rendering the sunset"), step(2, "Checking the page")])
        );
        await loadJobActivity(BRICK, "j1");
        await settle();
        expect(panel()).toBeNull();
        game.getBrickComputerJobActivity.mockResolvedValue(activity(true, [step(3, "Encoding the video")]));
        await loadJobActivity(BRICK, "j1");
        await settle();
        expect(words(panel())).toContain("Encoding the video");
    });

    it("is not shown to someone who has the screen, nor for a job that waits or is over", async () => {
        await open(
            computer({ status: "waiting", control: "person", waitingFor: "signin" }),
            activity(true, [step(1, "Rendering the sunset")])
        );
        expect(panel()).toBeNull();
        piece?.$destroy();
        piece = undefined;
        await open(
            computer({ status: "waiting", waitingFor: "details" }),
            activity(true, [step(1, "Rendering the sunset")])
        );
        expect(panel()).toBeNull();
    });

    it("never carries one job's answer to the next job", async () => {
        game.getBrickComputerJobActivity.mockImplementation((_brick, jobId) =>
            Promise.resolve(
                jobId === "j1"
                    ? activity(true, [step(1, "Rendering the sunset")])
                    : activity(undefined, [step(1, "New job step")])
            )
        );
        game.getBrickComputer.mockResolvedValue(computer());
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: vi.fn() } });
        await settle();
        expect(panel()).not.toBeNull();
        game.getBrickComputer.mockResolvedValue(computer({ id: "j2", title: "Next job" }));
        await loadBrickComputer(BRICK);
        await settle();
        expect(panel()).toBeNull();
    });

    it("reads only real booleans, and the latest step skips notes and pauses", () => {
        expect(parseJobBackgroundAt({ job: { backgroundAt: "2026-12-17T15:42:00.000Z" } })).toBe(
            "2026-12-17T15:42:00.000Z"
        );
        for (const bad of [
            undefined,
            null,
            {},
            { job: {} },
            { job: { backgroundAt: 5 } },
            { job: { backgroundAt: "soon" } },
        ])
            expect(parseJobBackgroundAt(bad)).toBeUndefined();
        expect(parseJobBackgroundStep({ job: { backgroundStep: "Working on the computer" } })).toBe(
            "Working on the computer"
        );
        for (const bad of [
            undefined,
            null,
            {},
            { job: {} },
            { job: { backgroundStep: 5 } },
            { job: { backgroundStep: "  " } },
        ])
            expect(parseJobBackgroundStep(bad)).toBeUndefined();
        expect(parseJobBackground({ job: { background: true } })).toBe(true);
        expect(parseJobBackground({ job: { background: false } })).toBe(false);
        for (const bad of [{ job: { background: "yes" } }, { job: {} }, { job: null }, null, undefined, 1]) {
            expect(parseJobBackground(bad)).toBeUndefined();
        }
        expect(
            latestStepOf([
                { seq: 1, label: "a", at: null, kind: "step", detail: null },
                { seq: 2, label: "b", at: null, kind: "note", detail: null },
                { seq: 3, label: "c", at: null, kind: "pause", detail: null },
            ])?.label
        ).toBe("a");
        expect(latestStepOf([])).toBeUndefined();
        expect(latestStepOf(undefined)).toBeUndefined();
    });
});
