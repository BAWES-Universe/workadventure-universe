import { tick } from "svelte";
import { get, readable } from "svelte/store";
import type { Writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The job card, "Needs you" and "Working now", the "Worked with" link and the record (game #2277). Orbit is a stand-in
 * whose answers each test controls.
 */
vi.hoisted(() => {
    // The stores read the game's settings as they load
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
const switched = vi.hoisted(() => new Set<() => void>());
const game = vi.hoisted(() => ({
    onIdentityChange: (listener: () => void) => {
        switched.add(listener);
        return () => switched.delete(listener);
    },
    getMyBrickWork: vi.fn<() => Promise<unknown>>(),
    getBrickWorkRecord: vi.fn<(id: string) => Promise<unknown>>(),
    stopBrickWork: vi.fn<(id: string) => Promise<unknown>>(),
    askMoreForBrickWork: vi.fn<(id: string) => Promise<unknown>>(),
    openBrickMind: vi.fn<(brickId: string, wish: string) => void>(),
    warn: vi.fn<(message: string) => void>(),
    openModal: vi.fn<(component: unknown, props: unknown) => void>(),
    openBrickChat: vi.fn<(brickId: string) => Promise<unknown>>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../Stores/ChatStore", async () => {
    const store = await import("svelte/store");
    return { bricksPageOpenStore: store.writable(true) };
});
vi.mock("../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "http://pusher.test/" }));
// A WOKA is drawn on a canvas, which this test environment has none of
vi.mock("../../Stores/StoredWokaStore", async () => {
    const store = await import("svelte/store");
    return { storedWokaStore: () => store.readable<string | undefined>(undefined) };
});
vi.mock(
    "../../../Components/Woka/WokaImage.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: new Proxy({}, { get: () => () => undefined }),
}));
vi.mock("../../../external-modules/bots/stores/BotWokaCatalogStore", async () => {
    const store = await import("svelte/store");
    return { botWokaCatalogStore: store.readable(null), ensureBotWokaCatalog: () => Promise.resolve() };
});
vi.mock("../BrickChat", () => ({ openBrickChat: game.openBrickChat }));
vi.mock("../MyBricksStore", async () => {
    const store = await import("svelte/store");
    return {
        myBricksStore: store.readable([
            { id: "mock", name: "Mock Brick", characterTextureId: "brick-orange" },
            { id: "build", name: "Build Brick", characterTextureId: "brick-green" },
        ]),
    };
});
vi.mock("svelte-modals", () => ({ openModal: game.openModal, closeModal: vi.fn() }));
vi.mock("../Templates/OpenBrick", () => ({ openBrickMind: game.openBrickMind }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { bricksPageOpenStore } from "../../Stores/ChatStore";
import { userIsConnected } from "../../../Stores/MenuStore";
import BricksNow from "../BricksNow.svelte";
import BrickWorkCard from "../BrickWorkCard.svelte";
import BrickWorkedWith from "../BrickWorkedWith.svelte";
import BrickWorkRecordSheet from "../BrickWorkRecordSheet.svelte";
import { BRICK_WORK_IDLE_POLL_MS, BRICK_WORK_POLL_MS, followBrickJob, stopBrickJob } from "../BrickWorkStore";
import { addNeedsYou, needsYouStore } from "../NeedsYou";

const connected = userIsConnected as unknown as Writable<boolean>;
const job = (status: string, more: Record<string, unknown> = {}) => ({
    id: "job-1",
    fromId: "mock",
    toId: "build",
    toName: "Build Brick",
    ask: "Review the settings page.",
    status,
    reason: null,
    createdAt: "2026-12-22T10:00:00.000Z",
    ...more,
});

type Piece = { $destroy: () => void };
const pieces: Piece[] = [];
function show<P extends Record<string, unknown>>(
    Component: new (options: { target: HTMLElement; props: P }) => Piece,
    props: P
): HTMLElement {
    const target = document.createElement("div");
    document.body.appendChild(target);
    pieces.push(new Component({ target, props }));
    return target;
}
/** Lets the stand-in's answers and the screen's update through. */
async function settle(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    await tick();
}
const one = (target: HTMLElement, testid: string) => target.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    game.openBrickChat.mockResolvedValue(undefined);
    game.getMyBrickWork.mockResolvedValue({ cards: [] });
    connected.set(true);
});

afterEach(() => {
    pieces.splice(0).forEach((piece) => piece.$destroy());
    document.body.innerHTML = "";
    // Forgets every job read
    connected.set(false);
    vi.useRealTimers();
});

describe("the job card", () => {
    it("shows who is working, with Stop, and reads again until the job ends", async () => {
        game.getBrickWorkRecord
            .mockResolvedValueOnce({ record: job("claimed") })
            .mockResolvedValue({ record: job("answered", { answer: "Looks good." }) });
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle();
        expect(one(card, "brickWorkCard")?.textContent).toContain("Review the settings page.");
        expect(card.textContent).toContain("Build Brick");
        expect(one(card, "brickWorkState")?.textContent).toBe("Working");
        expect(one(card, "brickWorkStop")).not.toBeNull();

        await settle(BRICK_WORK_POLL_MS);
        expect(one(card, "brickWorkState")?.textContent).toBe("Done");
        expect(one(card, "brickWorkStop")).toBeNull();

        await settle(BRICK_WORK_POLL_MS * 5);
        expect(game.getBrickWorkRecord).toHaveBeenCalledTimes(2);
    });

    it("draws nothing when Orbit has no record, and does not keep asking", async () => {
        game.getBrickWorkRecord.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle(BRICK_WORK_POLL_MS * 5);
        expect(one(card, "brickWorkCard")).toBeNull();
        expect(game.getBrickWorkRecord).toHaveBeenCalledTimes(1);
    });

    it("keeps what it showed when Orbit does not answer, and asks again", async () => {
        game.getBrickWorkRecord
            .mockResolvedValueOnce({ record: job("claimed") })
            .mockRejectedValue(new Error("Orbit did not answer in time"));
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle(BRICK_WORK_POLL_MS * 4);
        expect(one(card, "brickWorkState")?.textContent).toBe("Working");
        expect(game.getBrickWorkRecord.mock.calls.length).toBeGreaterThan(1);
    });

    it("stops the job and shows how it stands", async () => {
        game.getBrickWorkRecord
            .mockResolvedValueOnce({ record: job("claimed") })
            .mockResolvedValue({ record: job("stopped", { reason: "stopped", effects: ["done"] }) });
        game.stopBrickWork.mockResolvedValue({ status: "stopped" });
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle();
        one(card, "brickWorkStop")?.click();
        await settle();
        expect(game.stopBrickWork).toHaveBeenCalledWith("job-1");
        expect(one(card, "brickWorkState")?.textContent).toBe("Stopped");
        // Stop does not undo an App step that ran, and the card says it
        expect(card.textContent).toContain("The approved App step already ran.");
        expect(game.warn).not.toHaveBeenCalled();
    });

    it("says when Stop did not go through", async () => {
        game.getBrickWorkRecord.mockResolvedValue({ record: job("claimed") });
        game.stopBrickWork.mockRejectedValue(new Error("offline"));
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle();
        one(card, "brickWorkStop")?.click();
        await settle();
        expect(game.warn).toHaveBeenCalledWith("Couldn't stop it. Try again.");
        expect(one(card, "brickWorkState")?.textContent).toBe("Working");
    });

    it("says why a job ended without an answer", async () => {
        game.getBrickWorkRecord.mockResolvedValue({ record: job("ended", { reason: "provider_down" }) });
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle();
        expect(one(card, "brickWorkState")?.textContent).toBe("Couldn't finish");
        expect(card.textContent).toContain("Couldn't reach its AI");
    });
});

describe("what a job used, and when the replies run out", () => {
    const later = () => new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    const outOf = (more: Record<string, unknown> = {}) =>
        job("ended", {
            reason: "usage",
            started: false,
            usedUp: { limit: "tasks", resumesAt: later(), canAsk: true, asked: false, ...more },
        });
    const card = async (record: unknown) => {
        game.getBrickWorkRecord.mockResolvedValue({ record });
        const target = show(BrickWorkCard, { workId: "job-1" });
        await settle();
        return target;
    };

    it("counts the replies taken from the allowance, one or many", async () => {
        const single = await card(job("claimed", { replies: 1 }));
        expect(one(single, "brickWorkUsed")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "From your allowance 1 reply"
        );
        expect(one(single, "brickWorkStop")).not.toBeNull();
    });

    it("names the person's own key instead of a number", async () => {
        const own = await card(job("answered", { ownKey: true }));
        expect(one(own, "brickWorkUsed")?.textContent?.trim()).toBe("On your own AI key");
    });

    it("draws no line for a job that has used nothing yet", async () => {
        const fresh = await card(job("claimed"));
        expect(one(fresh, "brickWorkUsed")).toBeNull();
    });

    it("says it did not start, which replies ran out and when they are back", async () => {
        const out = await card(outOf());
        expect(one(out, "brickWorkState")?.textContent).toBe("Not started");
        expect(out.textContent).toContain("Couldn't start");
        const block = one(out, "brickWorkUsedUp")?.textContent ?? "";
        expect(block).toContain("Your replies for goals and tasks are used up");
        expect(block).toMatch(/They're back at .+\. You can still chat with me\. When there's more, ask me again\./);
    });

    it("does not say they can still chat when everything is used up, nor give a time nobody knows", async () => {
        const out = await card(outOf({ limit: "replies", resumesAt: null, canAsk: false }));
        const block = one(out, "brickWorkUsedUp")?.textContent ?? "";
        expect(block).toContain("Your replies are used up");
        expect(block).not.toContain("still chat");
        expect(block).not.toContain("back at");
        expect(one(out, "brickWorkAskMore")).toBeNull();
        expect(one(out, "brickWorkOwnAccount")).not.toBeNull();
    });

    const gone = () => job("ended", { reason: "usage", started: false });
    const reads = () => game.getBrickWorkRecord.mock.calls.length;

    const note = (target: HTMLElement) => one(target, "brickWorkUsedUp")?.textContent ?? "";
    const past = () => new Date(Date.now() - 1000).toISOString();
    const soon = () => new Date(Date.now() + 60_000).toISOString();

    it("keeps what it showed, as checking, while the read at that time is slow or fails", async () => {
        const out = await card(outOf({ resumesAt: soon() }));
        const unanswered = new Promise<never>(() => {});
        game.getBrickWorkRecord.mockReturnValueOnce(unanswered);
        await settle(60_000);
        expect(note(out)).toContain("Your replies for goals and tasks are used up");
        expect(note(out)).toContain("Checking if they're back");
        expect(note(out)).not.toContain("back at");

        game.getBrickWorkRecord.mockRejectedValue(Object.assign(new Error("down"), { status: 500 }));
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(note(out)).toContain("Checking if they're back");
        game.getBrickWorkRecord.mockResolvedValue({ record: gone() });
        await settle(BRICK_WORK_POLL_MS * 3);
        expect(one(out, "brickWorkUsedUp")).toBeNull();
    });

    it("does not give a passed time as still to come, and reads until Orbit agrees", async () => {
        const out = await card(outOf({ resumesAt: past() }));
        expect(note(out)).toContain("Checking if they're back");
        expect(note(out)).not.toContain("back at");
        await settle(BRICK_WORK_IDLE_POLL_MS - 1);
        expect(reads()).toBe(1);
        game.getBrickWorkRecord.mockResolvedValue({ record: gone() });
        await settle(1);
        expect(one(out, "brickWorkUsedUp")).toBeNull();
        await settle(BRICK_WORK_IDLE_POLL_MS * 3);
        expect(reads()).toBe(2);
    });

    it("drops the used-up card when that time comes while it is on screen, and reads the job once more", async () => {
        const out = await card(outOf({ resumesAt: new Date(Date.now() + 60_000).toISOString() }));
        expect(one(out, "brickWorkUsedUp")).not.toBeNull();
        game.getBrickWorkRecord.mockResolvedValue({ record: gone() });
        await settle(60_000);
        expect(one(out, "brickWorkUsedUp")).toBeNull();
        expect(reads()).toBe(2);
        await settle(BRICK_WORK_POLL_MS * 5);
        expect(reads()).toBe(2);
    });

    it("shows the replies used up once more when they have run out again by that time", async () => {
        const out = await card(outOf({ resumesAt: new Date(Date.now() + 60_000).toISOString() }));
        game.getBrickWorkRecord.mockResolvedValue({ record: outOf() });
        await settle(60_000);
        expect(note(out)).toContain("back at");
        expect(note(out)).not.toContain("Checking");
    });

    it("reads the card again on coming back to the game, so more replies show, and the job stays ended", async () => {
        const out = await card(outOf({ asked: true }));
        // Given too little: still used up, and asking is possible again
        game.getBrickWorkRecord.mockResolvedValue({ record: outOf() });
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(one(out, "brickWorkAskMore")?.textContent).toBe("Ask for more");
        // Given enough
        game.getBrickWorkRecord.mockResolvedValue({ record: gone() });
        document.dispatchEvent(new Event("visibilitychange"));
        await settle();
        expect(one(out, "brickWorkUsedUp")).toBeNull();
        expect(one(out, "brickWorkState")?.textContent).toBe("Not started");
        expect(reads()).toBe(3);
    });

    it("reads a job that stopped for want of replies again each time it is opened, and no other ended job", async () => {
        const first = followBrickJob("job-1");
        game.getBrickWorkRecord.mockResolvedValue({ record: outOf() });
        await settle();
        first.release();
        game.getBrickWorkRecord.mockResolvedValue({ record: gone() });
        const again = followBrickJob("job-1");
        await settle();
        expect(get(again.job)?.usedUp).toBeUndefined();
        expect(reads()).toBe(2);
        again.release();

        game.getBrickWorkRecord.mockResolvedValue({ record: job("answered") });
        const done = followBrickJob("job-2");
        await settle();
        done.release();
        followBrickJob("job-2").release();
        await settle();
        expect(reads()).toBe(3);
    });

    it("takes an ask as sent when only Orbit's answer to it was lost", async () => {
        game.askMoreForBrickWork.mockRejectedValue(new Error("network"));
        const out = await card(outOf());
        game.getBrickWorkRecord.mockResolvedValue({ record: outOf({ asked: true }) });
        one(out, "brickWorkAskMore")?.click();
        await settle();
        expect(one(out, "brickWorkAskMore")?.textContent).toBe("Asked");
        expect(game.warn).not.toHaveBeenCalled();
    });

    it("asks for more once, and shows that it did", async () => {
        game.askMoreForBrickWork.mockResolvedValue({ asked: true });
        const out = await card(outOf());
        one(out, "brickWorkAskMore")?.click();
        await settle();
        expect(game.askMoreForBrickWork).toHaveBeenCalledWith("job-1");
        expect(one(out, "brickWorkAskMore")?.textContent).toBe("Asked");
        expect((one(out, "brickWorkAskMore") as HTMLButtonElement).disabled).toBe(true);
        expect(game.warn).not.toHaveBeenCalled();
    });

    it("reads the job again when the ask does not go through, and says so while replies are still out", async () => {
        game.askMoreForBrickWork.mockRejectedValue(Object.assign(new Error("no"), { status: 500 }));
        const out = await card(outOf());
        one(out, "brickWorkAskMore")?.click();
        await settle();
        expect(game.warn).toHaveBeenCalledWith("Couldn't send it. Try again.");
        expect(one(out, "brickWorkUsedUp")).not.toBeNull();
    });

    it("warns of nothing when the replies are back by the time it asks", async () => {
        game.askMoreForBrickWork.mockRejectedValue(Object.assign(new Error("no"), { status: 409 }));
        const out = await card(outOf());
        game.getBrickWorkRecord.mockResolvedValue({ record: job("ended", { reason: "usage" }) });
        one(out, "brickWorkAskMore")?.click();
        await settle();
        expect(game.warn).not.toHaveBeenCalled();
        expect(one(out, "brickWorkUsedUp")).toBeNull();
    });

    it("opens the helper's own page to put it on the person's AI account", async () => {
        const out = await card(outOf());
        one(out, "brickWorkOwnAccount")?.click();
        expect(game.openBrickMind).toHaveBeenCalledWith("build", "own-account");
    });
});

describe("Stop, when Orbit cannot be read again", () => {
    it("shows the job stopped on the card and the page, and keeps asking for the rest", async () => {
        game.getBrickWorkRecord
            .mockResolvedValueOnce({ record: job("claimed") })
            .mockRejectedValue(new Error("offline"));
        game.getMyBrickWork.mockResolvedValueOnce({ cards: [job("claimed")] }).mockRejectedValue(new Error("offline"));
        game.stopBrickWork.mockResolvedValue({ status: "stopped" });
        const card = show(BrickWorkCard, { workId: "job-1" });
        const page = show(BricksNow, {});
        await settle();
        one(card, "brickWorkStop")?.click();
        await settle();
        expect(one(card, "brickWorkState")?.textContent).toBe("Stopped");
        expect(one(card, "brickWorkStop")).toBeNull();
        expect(one(page, "bricksWorking")).toBeNull();

        game.getBrickWorkRecord.mockResolvedValue({
            record: job("stopped", { reason: "stopped", effects: ["done"] }),
        });
        await settle(BRICK_WORK_POLL_MS * 3);
        expect(card.textContent).toContain("The approved App step already ran.");
        const asked = game.getBrickWorkRecord.mock.calls.length;
        await settle(BRICK_WORK_POLL_MS * 10);
        expect(game.getBrickWorkRecord).toHaveBeenCalledTimes(asked);
    });

    it("says nothing of a Stop pressed under the account before", async () => {
        let answer: (value: unknown) => void = () => undefined;
        game.stopBrickWork.mockReturnValue(
            new Promise<unknown>((resolve) => {
                answer = resolve;
            })
        );
        game.getBrickWorkRecord
            .mockResolvedValueOnce({ record: job("claimed") })
            .mockRejectedValue(new Error("offline"));
        const followed = followBrickJob("job-1");
        await settle();
        const stopped = stopBrickJob("job-1");
        switched.forEach((listener) => listener());
        answer({ status: "stopped" });
        await stopped;
        expect(get(followed.job)).toBeUndefined();
        followed.release();
    });
});

describe("answers that arrive late", () => {
    /** An answer from Orbit that the test lets through when it wants to. */
    function late() {
        let arrive: (value: unknown) => void = () => undefined;
        const answer = new Promise<unknown>((resolve) => {
            arrive = resolve;
        });
        return { answer, arrive };
    }

    it("drops what a let-go read brings back, so a finished job stays finished", async () => {
        const first = late();
        game.getBrickWorkRecord
            .mockReturnValueOnce(first.answer)
            .mockResolvedValue({ record: job("answered", { answer: "Done." }) });
        followBrickJob("job-1").release();
        const again = followBrickJob("job-1");
        await settle();
        first.arrive({ record: job("claimed") });
        await settle(BRICK_WORK_POLL_MS * 5);
        expect(get(again.job)?.status).toBe("answered");
        again.release();
    });

    it("drops an older read that arrives after the one Stop asked for", async () => {
        const slow = late();
        game.getBrickWorkRecord
            .mockReturnValueOnce(slow.answer)
            .mockResolvedValue({ record: job("stopped", { reason: "stopped" }) });
        game.stopBrickWork.mockResolvedValue({ status: "stopped" });
        const followed = followBrickJob("job-1");
        await stopBrickJob("job-1");
        slow.arrive({ record: job("claimed") });
        await settle();
        expect(get(followed.job)?.status).toBe("stopped");
        await settle(BRICK_WORK_POLL_MS * 5);
        expect(game.getBrickWorkRecord).toHaveBeenCalledTimes(2);
        followed.release();
    });
});

describe("signing out, or another account in place", () => {
    it("lets an earlier holder let go without stopping the one that follows now", async () => {
        game.getBrickWorkRecord.mockResolvedValue({ record: job("claimed") });
        const first = followBrickJob("job-1");
        await settle();
        connected.set(false);
        connected.set(true);
        const second = followBrickJob("job-1");
        first.release();
        await settle();
        game.getBrickWorkRecord.mockClear();
        await settle(BRICK_WORK_POLL_MS * 2);
        expect(game.getBrickWorkRecord).toHaveBeenCalled();
        second.release();
    });

    it("clears a card that stays on screen, and reads it again once signed in", async () => {
        game.getBrickWorkRecord.mockResolvedValue({ record: job("claimed") });
        const card = show(BrickWorkCard, { workId: "job-1" });
        await settle();
        connected.set(false);
        await settle();
        expect(one(card, "brickWorkCard")).toBeNull();
        game.getBrickWorkRecord.mockResolvedValue({ record: job("answered", { answer: "Done." }) });
        connected.set(true);
        await settle(1);
        expect(one(card, "brickWorkState")?.textContent).toBe("Done");
    });

    it("forgets the account before, its late answers too, and reads the new one's", async () => {
        const slow = new Promise<unknown>((resolve) => {
            setTimeout(() => resolve({ cards: [job("claimed")] }), 100);
        });
        game.getMyBrickWork.mockReturnValueOnce(slow).mockResolvedValue({ cards: [] });
        game.getBrickWorkRecord.mockResolvedValue({ record: job("answered", { answer: "The first account's." }) });
        const record = followBrickJob("job-1");
        const page = show(BricksNow, {});
        await settle();
        expect(get(record.job)?.answer).toBe("The first account's.");

        game.getBrickWorkRecord.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
        switched.forEach((listener) => listener());
        expect(get(record.job)).toBeUndefined();
        await settle(200);
        expect(get(record.job)).toBeNull();
        expect(one(page, "bricksWorking")).toBeNull();
        record.release();
    });
});

describe("the Bricks page's Needs you and Working now", () => {
    it("shows neither while nothing is open", async () => {
        const page = show(BricksNow, {});
        await settle();
        expect(one(page, "bricksNeedsYou")).toBeNull();
        expect(one(page, "bricksWorking")).toBeNull();
    });

    it("puts a job waiting for an OK under Needs you, and the others under Working now with Stop", async () => {
        game.getMyBrickWork.mockResolvedValue({
            cards: [job("waiting"), job("claimed", { id: "job-2", ask: "Plan the menu." })],
        });
        const page = show(BricksNow, {});
        await settle();
        expect(one(page, "bricksNeedsYouRow")?.textContent).toContain("Build Brick needs your OK");
        expect(one(page, "bricksWorkingRow")?.textContent).toContain("Plan the menu.");

        one(page, "bricksNeedsYouOpen")?.click();
        expect(game.openBrickChat).toHaveBeenCalledTimes(1);
        expect(game.openBrickChat).toHaveBeenCalledWith("mock");
        expect(get(bricksPageOpenStore)).toBe(false);

        game.openBrickChat.mockClear();
        game.stopBrickWork.mockResolvedValue({ status: "stopped" });
        game.getMyBrickWork.mockResolvedValue({ cards: [] });
        one(page, "bricksWorkingStop")?.click();
        await settle();
        expect(game.stopBrickWork).toHaveBeenCalledWith("job-2");
        // Stop on a row is not a tap on the row
        expect(game.openBrickChat).not.toHaveBeenCalled();
        expect(one(page, "bricksWorking")).toBeNull();
    });

    it("takes another feature's rows, and drops them when it lets go", async () => {
        const open = vi.fn();
        const page = show(BricksNow, {});
        const remove = addNeedsYou(
            readable([{ key: "meet:1", title: "Adam would like to meet you", picture: { src: undefined }, open }])
        );
        await settle();
        one(page, "bricksNeedsYouRow")?.click();
        expect(open).toHaveBeenCalled();
        remove();
        await settle();
        expect(one(page, "bricksNeedsYou")).toBeNull();
        expect(get(needsYouStore)).toEqual([]);
    });
});

describe("Worked with and the record", () => {
    it("links to what was said", async () => {
        game.getBrickWorkRecord.mockResolvedValue({
            record: job("answered", { answer: "Looks good.", endedAt: "2026-12-22T10:02:00.000Z" }),
        });
        const link = show(BrickWorkedWith, { workId: "job-1" });
        await settle();
        expect(one(link, "brickWorkedWith")?.textContent).toBe("Worked with Build Brick");
        one(link, "brickWorkedWith")?.click();
        expect(game.openModal).toHaveBeenCalledWith(BrickWorkRecordSheet, { workId: "job-1" });

        const sheet = show(BrickWorkRecordSheet, { workId: "job-1", isOpen: true });
        await settle();
        const text = one(sheet, "brickWorkRecord")?.textContent ?? "";
        expect(text).toContain("What was said");
        expect(text).toContain("Only you see this");
        expect(text).toContain("Mock Brick to Build Brick");
        expect(text).toContain("Build Brick to Mock Brick");
        expect(text).toContain("Looks good.");
    });

    it("shows no link for a job with no record", async () => {
        game.getBrickWorkRecord.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
        const link = show(BrickWorkedWith, { workId: "job-1" });
        await settle();
        expect(one(link, "brickWorkedWith")).toBeNull();
    });
});
