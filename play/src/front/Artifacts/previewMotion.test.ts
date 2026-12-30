/* eslint-disable no-await-in-loop -- each gesture advances the same clock in order */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewMotion } from "./previewMotion";

const clean: (() => void)[] = [];
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const pointer = (node: HTMLElement, type: string, extra: Record<string, unknown> = {}) => {
    const { clientX = 40, ...fields } = extra;
    const event = new MouseEvent(type, { bubbles: true, clientX: Number(clientX), clientY: 50, cancelable: true });
    Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true }, fields);
    node.dispatchEvent(event);
};
function card(key = "a", chat = false, top = 300, clip = true) {
    const host = document.createElement("button");
    document.body.appendChild(host);
    const box = document.createElement("span");
    host.appendChild(box);
    box.getBoundingClientRect = () =>
        ({ top, left: 0, right: 160, bottom: top + 100, height: 100, width: 160 } as DOMRect);
    const video = document.createElement("video");
    const play = vi.fn().mockResolvedValue(undefined);
    video.play = play;
    video.load = vi.fn();
    const pause = vi.fn();
    video.pause = pause;
    box.appendChild(video);
    const action = previewMotion(box, {
        key,
        clip: clip ? "https://files.example/" + key + ".mp4" : undefined,
        chat,
        passive: false,
    })!;
    const open = vi.fn();
    host.onclick = open;
    clean.push(() => {
        action.destroy();
        host.remove();
    });
    const click = (detail = 1) =>
        host.dispatchEvent(new MouseEvent("click", { bubbles: true, detail, cancelable: true }));
    const up = () => {
        pointer(host, "pointerup");
        click();
    };
    const down = () => pointer(host, "pointerdown");
    return { host, box, video, open, down, up, click, play, pause, update: action.update.bind(action) };
}

describe("one silent preview across panels", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
    });
    afterEach(() => {
        clean.splice(0).forEach((remove) => remove());
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
    it.each([40, 150, 350, 450])("opens one tap lasting %i ms", async (ms) => {
        const a = card();
        a.down();
        await advance(ms);
        expect(a.play).toHaveBeenCalledTimes(ms >= 200 ? 1 : 0);
        a.up();
        expect(a.open).toHaveBeenCalledTimes(1);
    });
    it.each([700, 1800])("a %i ms look only lifts and plays until release", async (ms) => {
        const a = card();
        a.down();
        await advance(ms);
        expect(a.host.hasAttribute("data-looking")).toBe(true);
        expect(a.box.hasAttribute("data-playing")).toBe(true);
        a.video.dispatchEvent(new Event("ended"));
        expect(a.play).toHaveBeenCalledTimes(2);
        a.up();
        expect(a.open).not.toHaveBeenCalled();
        expect(a.video.hasAttribute("src")).toBe(false);
        a.down();
        a.up();
        expect(a.open).toHaveBeenCalledTimes(1);
    });
    it.each([75, 350, 730])("keeps a long look when a pending clip arrives at %i ms", async (ms) => {
        const a = card("game", false, 100, false);
        a.down();
        await advance(ms);
        a.update({ key: "game", clip: "https://files.example/clip.mp4", chat: false, passive: false });
        await advance(800 - ms);
        expect(a.host.hasAttribute("data-looking")).toBe(true);
        expect(a.play).toHaveBeenCalledOnce();
        pointer(a.host, "pointerup");
        a.update({ key: "game", chat: false, passive: false });
        a.click();
        expect(a.open).not.toHaveBeenCalled();
        a.down();
        a.up();
        expect(a.open).toHaveBeenCalledOnce();
    });
    it.each([
        [100, 0],
        [900, 1],
    ])("plays a clip that arrives %i ms into a hover, never before the rest", async (ms, atOnce) => {
        const a = card("game", false, 100, false);
        pointer(a.host, "pointermove", { pointerType: "mouse" });
        await advance(ms);
        a.update({ key: "game", clip: "https://files.example/clip.mp4", chat: false, passive: false });
        await advance(0);
        expect(a.play).toHaveBeenCalledTimes(atOnce);
        await advance(300);
        expect(a.play).toHaveBeenCalledOnce();
        pointer(a.host, "pointerout", { pointerType: "mouse" });
        expect(a.box.hasAttribute("data-playing")).toBe(false);
    });
    it("a still lifts and does not open after a look", async () => {
        const a = card("page", false, 100, false);
        a.down();
        await advance(501);
        expect(a.host.hasAttribute("data-looking")).toBe(true);
        a.up();
        expect(a.play).not.toHaveBeenCalled();
        expect(a.open).not.toHaveBeenCalled();
        a.click(0);
        expect(a.open).toHaveBeenCalledOnce();
    });
    it("waits for a scroll then takes the first in reading order once per visit", async () => {
        const a = card(),
            b = card("b"),
            hidden = card("c", false, -5);
        await advance(900);
        expect(a.play).not.toHaveBeenCalled();
        for (const current of [a, b]) {
            window.dispatchEvent(new Event("scroll"));
            await advance(499);
            expect(current.video.hasAttribute("src")).toBe(false);
            await advance(1);
            expect(current.video.muted).toBe(true);
            expect(current.play).toHaveBeenCalledOnce();
            current.video.dispatchEvent(new Event("ended"));
            await advance(1500);
            expect(current.video.hasAttribute("src")).toBe(false);
        }
        window.dispatchEvent(new Event("scroll"));
        await advance(500);
        expect(a.play).toHaveBeenCalledOnce();
        expect(b.play).toHaveBeenCalledOnce();
        expect(hidden.video.hasAttribute("src")).toBe(false);
    });
    it("keeps phone chat gestures alone but supports a mouse hover in chat", async () => {
        const a = card("chat", true);
        a.down();
        await advance(700);
        expect(a.host.hasAttribute("data-looking")).toBe(false);
        expect(a.play).not.toHaveBeenCalled();
        a.up();
        pointer(a.host, "pointermove", { pointerType: "mouse" });
        await advance(249);
        expect(a.play).not.toHaveBeenCalled();
        await advance(1);
        expect(a.play).toHaveBeenCalledOnce();
        pointer(a.host, "pointerout", { pointerType: "mouse" });
        expect(a.pause).toHaveBeenCalledOnce();
    });
    it.each(["scroll", "slide", "cancel", "two", "blur"])("cancels a look on %s", async (reason) => {
        const a = card();
        a.down();
        await advance(650);
        if (reason === "slide") pointer(a.host, "pointermove", { clientX: 80 });
        else if (reason === "cancel") pointer(a.host, "pointercancel");
        else if (reason === "two") pointer(a.host, "pointerdown", { pointerId: 2, isPrimary: false });
        else window.dispatchEvent(new Event(reason));
        a.up();
        expect(a.open).not.toHaveBeenCalled();
        expect(a.video.hasAttribute("src")).toBe(false);
        expect(a.host.hasAttribute("data-looking")).toBe(false);
    });
    it("does not autoplay under reduced motion, allows a hold, leaves the still on a playback refusal", async () => {
        vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") }));
        const a = card();
        window.dispatchEvent(new Event("scroll"));
        await advance(1000);
        expect(a.play).not.toHaveBeenCalled();
        vi.mocked(a.play).mockRejectedValueOnce(new Error("refused"));
        a.down();
        await advance(750);
        expect(a.play).toHaveBeenCalledOnce();
        expect(a.box.hasAttribute("data-playing")).toBe(false);
        expect(a.video.hasAttribute("src")).toBe(false);
    });
    it("keeps 50 interrupted gestures silent while moving, with no duplicate play or opens", async () => {
        const cards = [card(), card("b"), card("c")];
        for (let i = 0; i < 50; i++) {
            const a = cards[i % 3];
            a.down();
            await advance((i * 223) % 890);
            expect(cards.filter((c) => c.video.hasAttribute("src")).length).toBeLessThanOrEqual(1);
            window.dispatchEvent(new Event("scroll"));
            a.up();
            expect(cards.some((c) => c.video.hasAttribute("src"))).toBe(false);
            expect(a.open).not.toHaveBeenCalled();
        }
    });
});
