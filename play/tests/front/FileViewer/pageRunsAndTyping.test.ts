import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepTyping } from "../../../src/front/FileViewer/keepTyping";
import { isPageHeld, releasePage, settlePage } from "../../../src/front/FileViewer/pageRuns";
import {
    closePage,
    onPageSlotFree,
    pageToAskAbout,
    pageToClose,
    takePageSlot,
    type PageSlot,
} from "../../../src/front/FileViewer/pageSlots";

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
            const slot: PageSlot = {
                inView: () => inView,
                usedAt: () => undefined,
                name: () => "page",
                evict: () => releases.get(slot)?.(),
            };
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

    /** A page on screen or not, used at a time or never, that says when it was closed. */
    function running(inView: boolean, used?: number) {
        let release: (() => void) | undefined;
        const page = {
            usedAt: used,
            closed: vi.fn(),
            slot: undefined as unknown as PageSlot,
            run: (tapped: boolean) => (release = takePageSlot(page.slot, tapped)) !== undefined,
            stop: () => release?.(),
        };
        page.slot = {
            inView: () => inView,
            usedAt: () => page.usedAt,
            name: () => "page",
            evict: () => {
                page.closed();
                release?.();
            },
        };
        return page;
    }

    it("closes a page never touched for a tapped third, never one that was used", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        const used = running(false, 5);
        const untouched = running(true);
        const third = running(true);
        used.run(false);
        untouched.run(false);

        // By itself it takes no place: the one out of view was used
        expect(third.run(false)).toBe(false);
        expect(pageToAskAbout()).toBeUndefined();
        expect(third.run(true)).toBe(true);
        expect(untouched.closed).toHaveBeenCalledTimes(1);
        expect(used.closed).not.toHaveBeenCalled();
        used.stop();
        third.stop();
    });

    it("asks when both were used, about the one used longest ago", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        const later = running(false, 20);
        const earlier = running(false, 10);
        const third = running(true);
        later.run(false);
        earlier.run(false);

        expect(third.run(true)).toBe(false);
        expect(later.closed).not.toHaveBeenCalled();
        expect(earlier.closed).not.toHaveBeenCalled();
        expect(pageToAskAbout()).toBe(earlier.slot);

        closePage(earlier.slot);
        expect(earlier.closed).toHaveBeenCalledTimes(1);
        expect(third.run(true)).toBe(true);
        // One that stopped while the question was up is left alone
        closePage(earlier.slot);
        expect(earlier.closed).toHaveBeenCalledTimes(1);
        later.stop();
        third.stop();
    });

    it("names the page that a tap would close, or ask about", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        const first = running(true);
        const second = running(true);
        const third = running(true);
        first.run(false);
        // A place is free: nothing closes
        expect(pageToClose(third.slot)).toBeUndefined();
        second.run(false);
        first.usedAt = 5;
        expect(pageToClose(third.slot)).toBe(second.slot);
        second.usedAt = 3;
        expect(pageToClose(third.slot)).toBe(second.slot);
        second.usedAt = 9;
        expect(pageToClose(third.slot)).toBe(first.slot);
        first.stop();
        second.stop();
    });

    it("never asks on a computer", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        const pages = [running(true, 1), running(true, 2), running(true)];
        for (const page of pages) expect(page.run(false)).toBe(true);
        expect(pageToAskAbout()).toBeUndefined();
        for (const page of pages) {
            expect(page.closed).not.toHaveBeenCalled();
            page.stop();
        }
    });
});
