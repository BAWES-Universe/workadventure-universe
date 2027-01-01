import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as BrickScreenSessionModule from "../Computer/BrickScreenSession";

const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    brickComputerAction: vi.fn<(brickId: string, action: string, ...rest: unknown[]) => Promise<unknown>>(),
    screenTicketForBrick: vi.fn(),
    screenSocketUrl: vi.fn(),
    warn: vi.fn<(message: string) => void>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the pieces read the computer on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
// The screen connection is the bot server's and noVNC's: here it is a recorder of what the picture asks for
const screens = vi.hoisted(() => ({
    sessions: [] as {
        want: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
        live: (on: boolean) => void;
    }[],
    order: [] as string[],
}));
vi.mock("../Computer/BrickScreenSession", async (importOriginal) => {
    const original = await importOriginal<typeof BrickScreenSessionModule>();
    return {
        ...original,
        createScreenSession: (_deps: unknown, _target: HTMLElement, onLive: (live: boolean) => void) => {
            const session = {
                want: vi.fn((mode: string) => screens.order.push(`want:${mode || "none"}`)),
                destroy: vi.fn(),
                live: onLive,
            };
            screens.sessions.push(session);
            return session;
        },
    };
});
const modals = vi.hoisted(() => new Set<{ $destroy: () => void }>());
vi.mock("svelte-modals", () => ({
    closeModal: vi.fn(),
    openModal: (
        component: new (options: { target: HTMLElement; props: Record<string, unknown> }) => { $destroy: () => void },
        props: Record<string, unknown> = {}
    ) => {
        const host = document.createElement("div");
        host.dataset.modal = "true";
        document.body.appendChild(host);
        const made = new component({
            target: host,
            props: { ...props, isOpen: true, close: () => made.$destroy() },
        });
        modals.add(made);
    },
}));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { i18nObject } from "../../../../i18n/i18n-util";
import {
    parseBrickComputer,
    parseComputerJob,
    type BrickComputerView,
    type ComputerJob,
} from "../Computer/BrickComputer";
import { loadBrickComputer, loadJobActivity } from "../Computer/BrickComputerStore";
import { brickScreenStore, closeBrickScreen, openBrickScreen } from "../Computer/BrickScreenStore";
import ComputerPictureCard from "../Computer/ComputerPictureCard.svelte";
import {
    barGivesWay,
    cardFrame,
    clockTime,
    hasPicture,
    jobEnd,
    nextCard,
    NO_CARD,
    parseJobStatus,
    shouldStream,
    stepKey,
    stillDue,
    stillFrom,
    type CardModel,
} from "../Computer/ComputerPictureCard";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const brick = { id: BRICK, name: "Recipe Brick" };

const jobRow = (over: Record<string, unknown> = {}) => ({
    id: "j1",
    title: "Book the table",
    status: "running",
    stepDone: 2,
    stepTotal: 5,
    stepLabel: "Opening the site",
    control: "brick",
    ...over,
});
const computerRow = (over: Record<string, unknown> = {}) => ({
    computer: {
        available: true,
        on: true,
        machine: "working",
        job: jobRow(),
        queued: [],
        month: { leftFraction: 0.8, unlimited: false, endsAt: "2026-12-31T00:00:00.000Z" },
        files: { bytes: 0, savedAt: null },
        ...over,
    },
});
const view = (over: Record<string, unknown> = {}): BrickComputerView => {
    const parsed = parseBrickComputer(computerRow(over));
    if (!parsed) throw new Error("fixture");
    return parsed;
};
const jobOf = (over: Record<string, unknown> = {}): ComputerJob => {
    const parsed = parseComputerJob(jobRow(over));
    if (!parsed) throw new Error("fixture");
    return parsed;
};

describe("which frame the picture card is in (the approved mock)", () => {
    it("working: a job that runs on a computer that works has a live picture", () => {
        expect(cardFrame(view())).toBe("working");
        expect(hasPicture("working")).toBe(true);
    });

    it("waking: the computer is starting, so no picture yet (also while it is restored)", () => {
        expect(cardFrame(view({ machine: "waking" }))).toBe("waking");
        expect(cardFrame(view({ machine: "restoring" }))).toBe("waking");
        expect(hasPicture("waking")).toBe(false);
    });

    it("waiting for you: a job that waits for the person, whatever it waits for, still has the picture", () => {
        for (const waitingFor of ["details", "signin", "upload", "pay", "submit", "answer"]) {
            expect(cardFrame(view({ job: jobRow({ status: "waiting", waitingFor }) }))).toBe("waiting");
        }
    });

    it("has no card when the bar alone tells it: queued, paused, nothing, computer off, no screen to watch", () => {
        expect(cardFrame(undefined)).toBeNull();
        expect(cardFrame(view({ job: null }))).toBeNull();
        expect(cardFrame(view({ job: null, queued: [jobRow({ status: "queued", queuedFor: "turn" })] }))).toBeNull();
        expect(cardFrame(view({ job: null, queued: [jobRow({ status: "queued", queuedFor: "paused" })] }))).toBeNull();
        expect(cardFrame(view({ on: false }))).toBeNull();
        expect(cardFrame(view({ machine: "resting" }))).toBeNull();
        expect(cardFrame(view({ machine: "cold" }))).toBeNull();
    });

    it("shows a held screen only once takeover is complete, and no card during a restart", () => {
        expect(cardFrame(view({ check: { state: "restarting", restartOffered: false } }))).toBeNull();
        expect(cardFrame(view({ job: jobRow({ status: "waiting", control: "person" }) }))).toBe("yours");
        expect(
            cardFrame(view({ job: jobRow({ status: "waiting", control: "person", screenHeldByPerson: false }) }), true)
        ).toBe("waiting");
        expect(
            cardFrame(view({ job: jobRow({ status: "waiting", control: "person", screenHeldByPerson: true }) }), true)
        ).toBe("yours");
        expect(cardFrame(view(), true)).toBe("background");
        // A person's job with the take-over check asking first is still "waiting for you": they are still watching
        expect(
            cardFrame(
                view({
                    job: jobRow({ status: "waiting", control: "person" }),
                    check: { state: "blocked", restartOffered: true },
                })
            )
        ).toBe("waiting");
    });
});

describe("when the picture asks for the screen", () => {
    const base = { frame: "working", onScreen: true, watchOpen: false, tabHidden: false } as const;

    it("only in the frames with a picture, while seen, with the tab in sight and Watch closed", () => {
        expect(shouldStream(base)).toBe(true);
        expect(shouldStream({ ...base, frame: "waiting" })).toBe(true);
        expect(shouldStream({ ...base, frame: "waking" })).toBe(false);
        expect(shouldStream({ ...base, frame: "yours" })).toBe(true);
        expect(shouldStream({ ...base, frame: "background" })).toBe(false);
        expect(shouldStream({ ...base, frame: null })).toBe(false);
        expect(shouldStream({ ...base, onScreen: false })).toBe(false);
        expect(shouldStream({ ...base, watchOpen: true })).toBe(false);
        expect(shouldStream({ ...base, tabHidden: true })).toBe(false);
    });

    it("the bar gives way only to a card that is drawn and on screen", () => {
        expect(barGivesWay(true, true)).toBe(true);
        expect(barGivesWay(true, false)).toBe(false);
        expect(barGivesWay(false, true)).toBe(false);
    });
});

describe("what the card is as the computer changes", () => {
    it("is live for the job that holds the computer with a frame, and a new job replaces everything", () => {
        const live = nextCard(NO_CARD, view());
        expect(live).toMatchObject({ kind: "live", job: { id: "j1" } });
        const done: CardModel = { kind: "done", job: jobOf(), at: "2026-12-16T10:00:00.000Z" };
        expect(nextCard(done, view({ job: jobRow({ id: "j2" }) }))).toMatchObject({ kind: "live", job: { id: "j2" } });
    });

    it("keeps the job while the bar alone tells it, and drops a done line when another job holds the computer without a frame", () => {
        const live = nextCard(NO_CARD, view());
        // the computer went to rest for a moment: the same job, nothing drawn, nothing ended
        expect(nextCard(live, view({ machine: "resting" })).kind).toBe("live");
        const done: CardModel = { kind: "done", job: jobOf(), at: "x" };
        expect(nextCard(done, view({ machine: "resting", job: jobRow({ id: "j2" }) }))).toEqual(NO_CARD);
    });

    it("ends the job the card showed when nothing holds the computer any more, and says nothing before the computer was read", () => {
        const live = nextCard(NO_CARD, view());
        expect(nextCard(live, undefined)).toBe(live);
        expect(nextCard(live, view({ job: null }))).toMatchObject({ kind: "ending", job: { id: "j1" } });
        expect(nextCard(live, view({ job: null, on: false }))).toMatchObject({ kind: "ending" });
        // a job that was never shown has nothing to end
        expect(nextCard(NO_CARD, view({ job: null }))).toEqual(NO_CARD);
        const ending = nextCard(live, view({ job: null }));
        expect(nextCard(ending, view({ job: null }))).toBe(ending);
    });
});

describe("how a job ended, from its Activity", () => {
    const answer = (status: unknown, steps: unknown = []) => ({ job: { id: "j1", title: "Book", status }, steps });

    it("is done only for a job Orbit says is done, with the time of its last step", () => {
        const steps = [
            { seq: 1, label: "Opened", at: "2026-12-16T10:00:00.000Z" },
            { seq: 3, label: "Paid", at: "2026-12-16T10:05:00.000Z" },
            { seq: 2, label: "Filled", at: "2026-12-16T10:03:00.000Z" },
        ];
        expect(parseJobStatus(answer("done"))).toBe("done");
        expect(jobEnd(answer("done", steps))).toEqual({ kind: "done", at: "2026-12-16T10:05:00.000Z" });
        expect(jobEnd(answer("done", [{ seq: 1, label: "Opened" }]))).toEqual({ kind: "done", at: null });
        expect(jobEnd(answer("done"))).toEqual({ kind: "done", at: null });
    });

    it("takes the card away for stopped, failed, any other status, a malformed answer and a failed read", () => {
        for (const status of ["stopped", "failed", "queued", "running", "waiting", "nope", 7, undefined]) {
            expect(jobEnd(answer(status))).toEqual({ kind: "gone" });
        }
        expect(jobEnd(undefined)).toEqual({ kind: "gone" });
        expect(jobEnd(null)).toEqual({ kind: "gone" });
        expect(jobEnd("done")).toEqual({ kind: "gone" });
        expect(jobEnd({ steps: [] })).toEqual({ kind: "gone" });
        expect(jobEnd({ job: "done" })).toEqual({ kind: "gone" });
    });

    it("writes a time like Activity does, and nothing for what is not a time", () => {
        expect(clockTime("2026-12-16T10:05:00.000Z", "en-US")).toMatch(/\d{1,2}:05/);
        expect(clockTime(null)).toBe("");
        expect(clockTime("not a time")).toBe("");
    });
});

describe("the still under Reduce motion", () => {
    it("is taken for the first frame and then only when the step changes, not on other updates", () => {
        const a = stepKey(jobOf());
        expect(stillDue(null, a)).toBe(true);
        expect(stillDue(a, a)).toBe(false);
        // the same step with other news (a new title) is not a new step
        expect(stepKey(jobOf({ title: "Book the table!" }))).toBe(a);
        expect(stillDue(a, stepKey(jobOf({ stepLabel: "Choosing a time" })))).toBe(true);
        expect(stillDue(a, stepKey(jobOf({ stepDone: 3 })))).toBe(true);
        expect(stillDue(a, stepKey(null))).toBe(false);
    });

    it("copies a canvas that can be read, and nothing from an empty or refused one", () => {
        const canvas = document.createElement("canvas");
        canvas.width = 0;
        expect(stillFrom(canvas)).toBeUndefined();
        expect(stillFrom(null)).toBeUndefined();
        canvas.width = 4;
        canvas.height = 4;
        canvas.toDataURL = vi.fn(() => "data:image/png;base64,AAAA");
        expect(stillFrom(canvas)).toBe("data:image/png;base64,AAAA");
        canvas.toDataURL = vi.fn(() => {
            throw new DOMException("tainted", "SecurityError");
        });
        expect(stillFrom(canvas)).toBeUndefined();
    });
});

describe("the words", () => {
    it("has the new words in English and Arabic, and Arabic for the bar words the mock draws in Arabic", () => {
        loadLocale("en-US");
        loadLocale("ar-SA");
        for (const locale of ["en-US", "ar-SA"] as const) {
            const words = i18nObject(locale).chat.brick;
            expect(words.computerCard.live()).toBeTruthy();
            expect(words.computerCard.stillAt({ time: "9:41" })).toContain("9:41");
            expect(words.computerCard.doneAt({ name: "Recipe Brick", time: "9:41" })).toContain("Recipe Brick");
            expect(words.computerCard.doneAt({ name: "Recipe Brick", time: "9:41" })).toContain("9:41");
            expect(words.computerCard.activity()).toBeTruthy();
            expect(words.computerCard.screenLabel({ name: "Recipe Brick", step: "Opening" })).toContain("Opening");
        }
        const english = i18nObject("en-US").chat.brick;
        expect(english.computerCard.doneAt({ name: "Recipe Brick", time: "9:41" })).toBe(
            "Recipe Brick's computer · Done at 9:41"
        );
        expect(english.computerCard.screenLabel({ name: "Recipe Brick", step: "Opening" })).toBe(
            "Recipe Brick's screen: Opening"
        );
        // Arabic has its own words for the four bar words the mock draws in Arabic (they used to fall back to English)
        const arabic = i18nObject("ar-SA").chat.brick.computer;
        expect(arabic.machine({ name: "Recipe Brick" })).toBe("حاسوب Recipe Brick");
        expect(arabic.stop()).toBe("إيقاف");
        expect(arabic.watch()).toBe("شاهد");
        expect(arabic.takeOver()).toBe("تولَّ التحكم");
        expect(i18nObject("ar-SA").chat.brick.computerCard.doneAt({ name: "Recipe Brick", time: "9:41" })).toBe(
            "حاسوب Recipe Brick · انتهى 9:41"
        );
    });
});

// What the browser offers: the page's seeing, and its Reduce motion
let seeing: ((seen: boolean) => void) | undefined;
let observedRoot: unknown;
class FakeObserver {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void, options?: { root?: unknown }) {
        observedRoot = options?.root;
        seeing = (seen) => callback([{ isIntersecting: seen }]);
    }
    observe() {
        // seen only when the test says so
    }
    disconnect() {
        seeing = undefined;
    }
    unobserve() {
        // nothing
    }
}
let motionListeners: ((event: { matches: boolean }) => void)[] = [];
function reduceMotion(on: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
        matches: on && query.includes("reduce"),
        addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
            motionListeners.push(listener),
        removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
            motionListeners = motionListeners.filter((each) => each !== listener);
        },
    }));
}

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

describe("the picture card in a Brick's chat", () => {
    let target: HTMLElement;
    let piece: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        screens.sessions.length = 0;
        screens.order.length = 0;
        closeBrickScreen();
        motionListeners = [];
        vi.stubGlobal("IntersectionObserver", FakeObserver);
        reduceMotion(false);
        target = document.createElement("ul");
        document.body.appendChild(target);
    });
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
        target.remove();
        modals.forEach((modal) => modal.$destroy());
        modals.clear();
        document.querySelectorAll("[data-modal]").forEach((modal) => modal.remove());
        vi.unstubAllGlobals();
        setLocale("en-US");
    });

    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    async function show(read: unknown) {
        game.getBrickComputer.mockResolvedValue(read);
        await loadBrickComputer(BRICK);
        const root = document.createElement("div");
        piece = new ComputerPictureCard({ target, props: { brick, root } }) as unknown as typeof piece;
        await settle();
    }
    async function change(read: unknown) {
        game.getBrickComputer.mockResolvedValue(read);
        await loadBrickComputer(BRICK);
        await settle();
    }
    async function see(seen: boolean) {
        seeing?.(seen);
        await settle();
    }

    it("draws the working frame in the chat's list: the step line, a live picture, Stop and Watch", async () => {
        await show(computerRow());
        expect(target.querySelector("li")).not.toBeNull();
        expect(byId("brickComputerCard")?.getAttribute("data-frame")).toBe("working");
        expect(text()).toContain("Recipe Brick's computer");
        expect(byId("brickComputerCardLine")?.textContent).toBe("Book the table · Opening the site · step 2 of 5");
        expect(byId("brickComputerCardBadge")?.textContent).toContain("Live");
        expect(byId("brickComputerCardStop")?.textContent).toBe("Stop");
        expect(byId("brickComputerCardWatch")?.textContent).toBe("Watch");
        expect(target.querySelector('[data-testid="brickScreenView"]')).not.toBeNull();
        // the picture is not read by a screen reader: its button says what it is
        expect(target.querySelector(".cpc-view")?.getAttribute("aria-hidden")).toBe("true");
        // nothing is sent anywhere by drawing it
        expect(game.brickComputerAction).not.toHaveBeenCalled();
    });

    it("asks the scroller of the chat whether it is seen", async () => {
        await show(computerRow());
        expect(observedRoot).toBeInstanceOf(HTMLElement);
    });

    it("draws the waking frame with no picture and only Stop, and the waiting frame with the warm line and Take over", async () => {
        await show(computerRow({ machine: "waking" }));
        expect(byId("brickComputerCard")?.getAttribute("data-frame")).toBe("waking");
        expect(byId("brickComputerCardLine")?.textContent).toBe("Waking up");
        expect(byId("brickScreenConnecting")).not.toBeNull();
        expect(target.querySelector('[data-testid="brickScreenView"]')).toBeNull();
        expect(byId("brickComputerCardWatch")).toBeNull();
        expect(byId("brickComputerCardStop")).not.toBeNull();

        await change(computerRow({ job: jobRow({ status: "waiting", waitingFor: "signin" }) }));
        expect(byId("brickComputerCard")?.getAttribute("data-frame")).toBe("waiting");
        expect(byId("brickComputerCardLine")?.textContent).toMatch(/^Waiting for you · /);
        expect(byId("brickComputerCardLine")?.className).toContain("cpc-ask");
        expect(byId("brickComputerCardWatch")?.textContent).toBe("Take over");
    });

    it("hands back once, only when the person really holds the screen", async () => {
        const waiting = { status: "waiting", control: "person" };
        await show(computerRow({ job: jobRow({ ...waiting, screenHeldByPerson: false }) }));
        expect(byId("brickComputerCardHandBack")).toBeNull();
        expect(byId("brickComputerCardWatch")?.textContent).toBe("Take over");
        await change(computerRow({ job: jobRow({ ...waiting, screenHeldByPerson: true }) }));
        expect(text()).toContain("You have the screen");
        expect(byId("brickComputerCardWatch")).toBeNull();
        const button = byId("brickComputerCardHandBack");
        expect(button?.textContent).toBe("Hand back");
        game.brickComputerAction.mockResolvedValue(computerRow());
        button?.click();
        button?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
        expect(byId("brickComputerCardWatch")?.textContent).toBe("Watch");
    });

    it("uses the visible job's Activity for a step without a page, then returns to a view-only picture", async () => {
        const id = "background-job";
        game.getBrickComputerJobActivity.mockResolvedValue({
            job: {
                id,
                status: "running",
                background: true,
                backgroundStep: "Rendering",
                backgroundAt: "2026-12-17T14:18:00.000Z",
            },
            steps: [],
        });
        await show(computerRow({ job: jobRow({ id }) }));
        expect(game.getBrickComputerJobActivity).not.toHaveBeenCalled();
        await see(true);
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledWith(BRICK, id);
        expect(byId("brickComputerCardBackground")?.textContent).toContain("Rendering");
        expect(byId("brickComputerCardBadge")).toBeNull();
        expect(byId("brickComputerCardOpen")).toBeNull();
        expect(byId("brickComputerCardWatch")?.textContent).toBe("Watch");
        expect(screens.sessions[0].destroy).toHaveBeenCalled();
        game.getBrickComputerJobActivity.mockResolvedValue({
            job: { id, status: "running", background: false },
            steps: [],
        });
        await loadJobActivity(BRICK, id);
        await settle();
        expect(byId("brickComputerCardBackground")).toBeNull();
        expect(screens.sessions[screens.sessions.length - 1]?.want).toHaveBeenLastCalledWith("watch");
    });

    it("draws nothing for a queued, paused or idle computer: the bar stays as today", async () => {
        await show(computerRow({ job: null, queued: [jobRow({ id: "j9", status: "queued", queuedFor: "turn" })] }));
        expect(target.querySelector("li")).toBeNull();
        await change(computerRow({ job: null, queued: [jobRow({ id: "j9", status: "queued", queuedFor: "paused" })] }));
        expect(target.querySelector("li")).toBeNull();
        await change(computerRow({ job: null }));
        expect(target.querySelector("li")).toBeNull();
    });

    it("asks for the screen only in a picture frame while seen, and not when it is scrolled away", async () => {
        await show(computerRow());
        expect(screens.sessions).toHaveLength(1);
        // not seen yet
        expect(screens.sessions[0].want).toHaveBeenLastCalledWith("");
        await see(true);
        expect(screens.sessions[0].want).toHaveBeenLastCalledWith("watch");
        await see(false);
        expect(screens.sessions[0].want).toHaveBeenLastCalledWith("");
    });

    it("lets go of the screen when Watch is open and takes it again when Watch closes: one connection per person", async () => {
        await show(computerRow());
        await see(true);
        const session = screens.sessions[0];
        expect(session.want).toHaveBeenLastCalledWith("watch");
        // Watch opened by someone else (the bar, a card elsewhere)
        openBrickScreen(brick);
        await settle();
        expect(session.want).toHaveBeenLastCalledWith("");
        closeBrickScreen();
        await settle();
        expect(session.want).toHaveBeenLastCalledWith("watch");
    });

    it("lets go of its own connection before Watch opens, from its Watch button and from the picture", async () => {
        await show(computerRow());
        await see(true);
        const session = screens.sessions[0];
        const unsubscribe = brickScreenStore.subscribe((open) => {
            if (open) screens.order.push("watch-opened");
        });
        screens.order.splice(0);
        byId("brickComputerCardWatch")?.click();
        await settle();
        expect(screens.order).toEqual(["want:none", "watch-opened"]);
        closeBrickScreen();
        await settle();
        expect(session.want).toHaveBeenLastCalledWith("watch");
        screens.order.splice(0);
        byId("brickComputerCardOpen")?.click();
        await settle();
        expect(screens.order).toEqual(["want:none", "watch-opened"]);
        unsubscribe();
    });

    it("opens Watch once from a tap on the picture, and Take over from the waiting frame", async () => {
        await show(computerRow());
        const opened: unknown[] = [];
        const unsubscribe = brickScreenStore.subscribe((open) => open && opened.push(open));
        byId("brickComputerCardOpen")?.click();
        await settle();
        expect(opened).toEqual([brick]);
        unsubscribe();
        closeBrickScreen();
        await change(computerRow({ job: jobRow({ status: "waiting" }) }));
        const again: unknown[] = [];
        const unsubscribeAgain = brickScreenStore.subscribe((open) => open && again.push(open));
        byId("brickComputerCardWatch")?.click();
        await settle();
        expect(again).toEqual([brick]);
        unsubscribeAgain();
    });

    it("names the screen for a screen reader with its step, on the button over the picture", async () => {
        await show(computerRow());
        const tap = byId("brickComputerCardOpen");
        expect(tap?.tagName).toBe("BUTTON");
        expect(tap?.getAttribute("aria-label")).toBe(
            "Recipe Brick's screen: Book the table · Opening the site · step 2 of 5"
        );
    });

    it("keeps pointer and key events off the picture: it is inert, and the button over it takes every tap", async () => {
        await show(computerRow());
        const picture = target.querySelector<HTMLElement>(".cpc-view");
        expect(picture?.hasAttribute("inert")).toBe(true);
        const reached: string[] = [];
        const screenEnds = [picture, byId("brickScreenView"), target.querySelector<HTMLElement>(".bsv-target")];
        for (const element of screenEnds) {
            for (const type of ["pointerdown", "mousedown", "click", "keydown", "wheel", "touchstart"]) {
                element?.addEventListener(type, () => reached.push(type));
            }
        }
        const tap = byId("brickComputerCardOpen") as HTMLElement;
        for (const type of ["pointerdown", "mousedown", "keydown", "wheel", "touchstart"]) {
            tap.dispatchEvent(new Event(type, { bubbles: true }));
        }
        expect(reached).toEqual([]);
        // the picture's own screen never receives input: it is asked for as "watch" only
        await see(true);
        expect(screens.sessions[0].want).not.toHaveBeenCalledWith("input");
    });

    it("sends Stop through the bar's own path and guards a second tap", async () => {
        await show(computerRow());
        let answer!: (value: unknown) => void;
        game.brickComputerAction.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        byId("brickComputerCardStop")?.click();
        await settle();
        byId("brickComputerCardStop")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "stop", undefined, expect.any(String), ["j1"]);
        expect((byId("brickComputerCardStop") as HTMLButtonElement).disabled).toBe(true);
        answer(computerRow());
        await settle();
        expect((byId("brickComputerCardStop") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shrinks to one line when the job ends as done: the time of its last step, Activity, no picture", async () => {
        await show(computerRow());
        game.getBrickComputerJobActivity.mockResolvedValue({
            job: { id: "j1", title: "Book the table", status: "done" },
            steps: [
                { seq: 1, label: "Opened the site", at: "2026-12-16T10:00:00.000Z" },
                { seq: 2, label: "Booked", at: "2026-12-16T10:07:00.000Z" },
            ],
        });
        await change(computerRow({ machine: "resting", job: null }));
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledWith(BRICK, "j1");
        const done = byId("brickComputerCardDone");
        expect(done).not.toBeNull();
        expect(done?.textContent?.replace(/\s+/g, " ")).toContain(
            `Recipe Brick's computer · Done at ${clockTime("2026-12-16T10:07:00.000Z", "en-US")}`
        );
        expect(byId("brickComputerCardActivity")?.textContent).toContain("Activity");
        expect(byId("brickComputerCard")).toBeNull();
        expect(target.querySelector('[data-testid="brickScreenView"]')).toBeNull();
        expect(target.querySelector("canvas, img")).toBeNull();
        // the session of the picture is gone with it
        expect(screens.sessions[0].destroy).toHaveBeenCalled();
    });

    it("opens the job's Activity from the Done line", async () => {
        await show(computerRow());
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "j1", status: "done" }, steps: [] });
        await change(computerRow({ machine: "resting", job: null }));
        byId("brickComputerCardActivity")?.click();
        await settle();
        expect(document.querySelector("[data-modal]")).not.toBeNull();
    });

    it.each([
        ["stopped", () => Promise.resolve({ job: { id: "j1", status: "stopped" }, steps: [] })],
        ["failed", () => Promise.resolve({ job: { id: "j1", status: "failed" }, steps: [] })],
        ["an answer without a job", () => Promise.resolve({ steps: [] })],
        ["a read that failed", () => Promise.reject(new Error("offline"))],
    ])("takes the card away for %s", async (_name, read) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(computerRow());
        expect(byId("brickComputerCard")).not.toBeNull();
        game.getBrickComputerJobActivity.mockImplementation(read);
        await change(computerRow({ machine: "resting", job: null }));
        expect(target.querySelector("li")).toBeNull();
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    it("replaces the Done line when a new job starts, and ignores a late read for a job that was replaced", async () => {
        await show(computerRow());
        let late!: (value: unknown) => void;
        game.getBrickComputerJobActivity.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    late = resolve;
                })
        );
        await change(computerRow({ machine: "resting", job: null }));
        // a new job starts before the read came back
        await change(computerRow({ job: jobRow({ id: "j2", title: "Pay the bill" }) }));
        late({ job: { id: "j1", status: "done" }, steps: [] });
        await settle();
        expect(byId("brickComputerCardDone")).toBeNull();
        expect(byId("brickComputerCardLine")?.textContent).toContain("Pay the bill");

        // and a Done line is replaced by the next job
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "j2", status: "done" }, steps: [] });
        await change(computerRow({ machine: "resting", job: null }));
        expect(byId("brickComputerCardDone")).not.toBeNull();
        await change(computerRow({ job: jobRow({ id: "j3", title: "Another" }) }));
        expect(byId("brickComputerCardDone")).toBeNull();
        expect(byId("brickComputerCardLine")?.textContent).toContain("Another");
    });

    it("reads again when the same job ends a second time", async () => {
        await show(computerRow());
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "j1", status: "queued" }, steps: [] });
        // paused: it leaves the computer and is no Done line
        await change(computerRow({ job: null, queued: [jobRow({ status: "queued", queuedFor: "paused" })] }));
        expect(target.querySelector("li")).toBeNull();
        // resumed and then done
        await change(computerRow());
        expect(byId("brickComputerCard")).not.toBeNull();
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "j1", status: "done" }, steps: [] });
        await change(computerRow({ machine: "resting", job: null }));
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledTimes(2);
        expect(byId("brickComputerCardDone")).not.toBeNull();
    });

    it("keeps the picture out of session replay: the box holding the live view and the still is blocked from capture", async () => {
        await show(computerRow());
        const box = byId("brickComputerCardPicture");
        expect(box?.classList.contains("ph-no-capture")).toBe(true);
        // the live view is inside that box
        expect(box?.querySelector('[data-testid="brickScreenView"]')).not.toBeNull();
        // and the Done line holds no picture at all
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "j1", status: "done" }, steps: [] });
        await change(computerRow({ machine: "resting", job: null }));
        expect(byId("brickComputerCardPicture")).toBeNull();
        expect(target.querySelector("img, canvas")).toBeNull();
    });

    it("ignores a late read of a job that ended when another job has since taken the computer without a picture", async () => {
        await show(computerRow());
        let late!: (value: unknown) => void;
        game.getBrickComputerJobActivity.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    late = resolve;
                })
        );
        await change(computerRow({ machine: "resting", job: null }));
        // job B holds the computer but the computer is resting: no frame, so nothing is drawn
        await change(computerRow({ machine: "resting", job: jobRow({ id: "j2", title: "Pay the bill" }) }));
        late({ job: { id: "j1", status: "done" }, steps: [] });
        await settle();
        expect(byId("brickComputerCardDone")).toBeNull();
        expect(target.querySelector("li")).toBeNull();
    });

    it("reads a job's end once even when an older read comes back after a newer job started and ended", async () => {
        await show(computerRow());
        let first!: (value: unknown) => void;
        game.getBrickComputerJobActivity.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    first = resolve;
                })
        );
        await change(computerRow({ machine: "resting", job: null }));
        await change(computerRow({ job: jobRow({ id: "j2", title: "Pay the bill" }) }));
        game.getBrickComputerJobActivity.mockImplementationOnce(
            () =>
                new Promise(() => {
                    // job B's read stays open
                })
        );
        await change(computerRow({ machine: "resting", job: null }));
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledTimes(2);
        // job A's read comes back late: job B is still being read, and is not read a second time
        first({ job: { id: "j1", status: "done" }, steps: [] });
        await settle();
        await change(computerRow({ machine: "resting", job: null }));
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledTimes(2);
        expect(game.getBrickComputerJobActivity).toHaveBeenNthCalledWith(2, BRICK, "j2");
    });

    it("lets one Stop through even if the button is pressed again while its request is open", async () => {
        await show(computerRow());
        game.brickComputerAction.mockImplementationOnce(
            () =>
                new Promise(() => {
                    // never answered
                })
        );
        const stop = byId("brickComputerCardStop") as HTMLButtonElement;
        stop.click();
        await settle();
        // the button is off; even a tap that got through (a screen reader, a script) sends nothing more
        stop.disabled = false;
        stop.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
    });

    it("lets go of the screen while the tab is hidden and asks again when it is seen", async () => {
        await show(computerRow());
        await see(true);
        const session = screens.sessions[0];
        expect(session.want).toHaveBeenLastCalledWith("watch");
        let hidden = true;
        Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => (hidden ? "hidden" : "visible"),
        });
        try {
            document.dispatchEvent(new Event("visibilitychange"));
            await settle();
            expect(session.want).toHaveBeenLastCalledWith("");
            hidden = false;
            document.dispatchEvent(new Event("visibilitychange"));
            await settle();
            expect(session.want).toHaveBeenLastCalledWith("watch");
        } finally {
            delete (document as unknown as Record<string, unknown>).visibilityState;
        }
    });

    it("drops what it showed when the chat is another Brick's", async () => {
        await show(computerRow());
        expect(byId("brickComputerCard")).not.toBeNull();
        piece?.$set({ brick: { id: "other", name: "Other" } });
        game.getBrickComputer.mockResolvedValue(computerRow({ job: null, machine: "resting" }));
        await settle();
        expect(byId("brickComputerCard")).toBeNull();
        expect(byId("brickComputerCardDone")).toBeNull();
        expect(game.getBrickComputerJobActivity).not.toHaveBeenCalled();
    });

    describe("under Reduce motion", () => {
        const stillOf = (n: number) => `data:image/png;base64,STILL${n}`;
        let taken = 0;
        let toDataURL: { mockRestore(): void };
        beforeEach(() => {
            reduceMotion(true);
            taken = 0;
            toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => stillOf(++taken));
        });
        afterEach(() => {
            toDataURL.mockRestore();
        });
        // Real time: the still waits for the screen to have drawn
        async function wait(ms: number) {
            await new Promise<void>((resolve) => {
                setTimeout(resolve, ms);
            });
            await tick();
        }
        const withCanvas = () => {
            const canvas = document.createElement("canvas");
            canvas.width = 1440;
            canvas.height = 900;
            target.querySelector(".bsv-target")?.appendChild(canvas);
        };

        it(
            "shows a still with its time, no pulsing dot and no animation class, and a new still only at a new step",
            {
                timeout: 20000,
            },
            async () => {
                await show(computerRow());
                await wait(0);
                // the live canvas stays in the page, hidden; no still yet, so no badge
                expect(target.querySelector(".cpc-view")?.className).toContain("cpc-hidden");
                expect(byId("brickComputerCardStill")).toBeNull();
                expect(target.querySelector(".cpc-dot")).toBeNull();
                await see(true);

                withCanvas();
                screens.sessions[0].live(true);
                await wait(1100);
                expect(taken).toBe(1);
                const first = byId("brickComputerCardStill") as HTMLImageElement;
                expect(first.getAttribute("src")).toBe(stillOf(1));
                expect(byId("brickComputerCardBadge")?.textContent).toMatch(/^\s*At \d{1,2}:\d{2}/);
                expect(byId("brickComputerCardBadge")?.textContent).not.toContain("Live");
                expect(target.querySelector(".cpc-dot")).toBeNull();

                // other news about the computer (the month) is not a new step
                await change(
                    computerRow({ month: { leftFraction: 0.5, unlimited: false, endsAt: "2026-12-31T00:00:00.000Z" } })
                );
                await wait(1100);
                expect(taken).toBe(1);
                // a new step is
                await change(computerRow({ job: jobRow({ stepLabel: "Choosing a time", stepDone: 3 }) }));
                await wait(1100);
                expect(taken).toBe(2);
                expect(byId("brickComputerCardStill")?.getAttribute("src")).toBe(stillOf(2));
            }
        );

        it("keeps no copy anywhere but the image: nothing is stored or sent", { timeout: 20000 }, async () => {
            const store = vi.spyOn(Storage.prototype, "setItem");
            await show(computerRow());
            await see(true);
            withCanvas();
            screens.sessions[0].live(true);
            await wait(1100);
            expect(byId("brickComputerCardStill")).not.toBeNull();
            // the still sits inside the box session replay is told not to record
            expect(byId("brickComputerCardStill")?.closest(".ph-no-capture")).toBe(byId("brickComputerCardPicture"));
            expect(store).not.toHaveBeenCalled();
            expect(game.brickComputerAction).not.toHaveBeenCalled();
            expect(JSON.stringify(game.warn.mock.calls)).not.toContain("STILL");
            store.mockRestore();
        });

        it("follows a change of the setting while the card is open", async () => {
            reduceMotion(false);
            await show(computerRow());
            expect(byId("brickComputerCardBadge")?.textContent).toContain("Live");
            expect(target.querySelector(".cpc-dot")).not.toBeNull();
            expect(motionListeners.length).toBeGreaterThan(0);
            motionListeners.forEach((listener) => listener({ matches: true }));
            await settle();
            expect(target.querySelector(".cpc-dot")).toBeNull();
        });
    });

    it("says its words in Arabic", async () => {
        setLocale("ar-SA");
        await show(computerRow());
        expect(text()).toContain("حاسوب Recipe Brick");
        expect(byId("brickComputerCardStop")?.textContent).toBe("إيقاف");
        expect(byId("brickComputerCardWatch")?.textContent).toBe("شاهد");
        expect(byId("brickComputerCardBadge")?.textContent).toContain("مباشر");
        await change(computerRow({ job: jobRow({ status: "waiting", waitingFor: "signin" }) }));
        expect(byId("brickComputerCardWatch")?.textContent).toBe("تولَّ التحكم");
        // the main line is Arabic too, as the approved Arabic frame draws it
        expect(byId("brickComputerCardLine")?.textContent).toBe("ينتظرك · تسجيل الدخول");
        await change(computerRow({ machine: "waking" }));
        expect(byId("brickComputerCardLine")?.textContent).toBe("جارٍ التشغيل");
        await change(computerRow());
        expect(byId("brickComputerCardLine")?.textContent).toBe("Book the table · Opening the site · الخطوة 2 من 5");
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "j1", status: "done" }, steps: [] });
        await change(computerRow({ machine: "resting", job: null }));
        expect(byId("brickComputerCardDone")?.textContent).toContain("حاسوب Recipe Brick · انتهى");
        expect(byId("brickComputerCardActivity")?.textContent).toContain("النشاط");
    });
});
