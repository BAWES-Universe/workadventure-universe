import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepTyping } from "../../../src/front/FileViewer/keepTyping";
import { isPageHeld, releasePage, settlePage } from "../../../src/front/FileViewer/pageRuns";
import { onPageSlotFree, takePageSlot, type PageSlot } from "../../../src/front/FileViewer/pageSlots";

describe("a game that froze and was started again at once", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    const leave = (key: string) =>
        localStorage.setItem(key, JSON.stringify({ at: Date.now(), pages: ["$frozen", "from:sara"] }));

    it("holds the page, and the sender's others, once the note is seen not to beat", async () => {
        leave("universe.pages.running.dead");
        const settled = settlePage("$other", "sara");
        expect(settled).toBeDefined();
        await vi.advanceTimersByTimeAsync(2500);
        await settled;

        expect(isPageHeld("$frozen")).toBe(true);
        expect(isPageHeld("$other", "sara")).toBe(true);
        expect(isPageHeld("$other", "omar")).toBe(false);

        // Running one of theirs lets the others run again; the one that froze still waits.
        releasePage("$other", "sara");
        expect(isPageHeld("$third", "sara")).toBe(false);
        expect(isPageHeld("$frozen", "sara")).toBe(true);
    });

    it("leaves alone what a live window runs", async () => {
        leave("universe.pages.running.live");
        const settled = settlePage("$frozen");
        await vi.advanceTimersByTimeAsync(1000);
        leave("universe.pages.running.live");
        await vi.advanceTimersByTimeAsync(1500);
        await settled;

        expect(isPageHeld("$frozen")).toBe(false);
    });
});

describe("a page's frame and the field you type in", () => {
    let box: HTMLDivElement;
    let frame: HTMLIFrameElement;
    let field: HTMLInputElement;
    let action: { destroy: () => void };

    beforeEach(() => {
        box = document.createElement("div");
        frame = document.createElement("iframe");
        field = document.createElement("input");
        box.appendChild(frame);
        document.body.append(box, field);
        action = keepTyping(frame);
    });
    afterEach(() => {
        action.destroy();
        box.remove();
        field.remove();
    });

    const pointer = (type: string, pointerType: string) =>
        box.dispatchEvent(Object.assign(new Event(type), { pointerType }));

    it("is out of reach while a field has the keyboard and the mouse is elsewhere", () => {
        expect(frame.hasAttribute("inert")).toBe(false);
        field.focus();
        expect(frame.hasAttribute("inert")).toBe(true);
        pointer("pointerenter", "mouse");
        expect(frame.hasAttribute("inert")).toBe(false);
        pointer("pointerleave", "mouse");
        expect(frame.hasAttribute("inert")).toBe(true);
    });

    it("gives the field up on a first tap", () => {
        field.focus();
        pointer("pointerenter", "touch");
        expect(frame.hasAttribute("inert")).toBe(true);
        pointer("pointerdown", "touch");

        expect(document.activeElement).not.toBe(field);
        expect(frame.hasAttribute("inert")).toBe(false);
    });
});

describe("the places for running pages on a touch screen", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("tells a waiting page only when a place is really free", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        const releases = new Map<PageSlot, () => void>();
        const page = (inView: boolean): PageSlot => {
            const slot: PageSlot = { inView: () => inView, evict: () => releases.get(slot)?.() };
            return slot;
        };
        const take = (slot: PageSlot) => {
            const release = takePageSlot(slot, false);
            if (release) releases.set(slot, release);
            return release;
        };
        const away = page(false);
        const first = page(true);
        const second = page(true);
        take(away);
        take(first);
        const freed = vi.fn();
        const stop = onPageSlotFree(freed);

        // The one out of view gives its place to the one in view: nothing came free
        take(second);
        expect(freed).not.toHaveBeenCalled();
        expect(take(page(true))).toBeUndefined();

        releases.get(first)?.();
        expect(freed).toHaveBeenCalledTimes(1);
        releases.get(second)?.();
        stop();
    });
});
