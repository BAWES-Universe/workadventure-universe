import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captionPageMs, captionPages, readsAboveBrick, startBrickCaptions, type CaptionSpeech } from "../BrickCaption";
import { currentVoiceSpaceStore, soundBlockedStore, voiceChoiceStore } from "../VoiceBots";

vi.mock("../VoiceBots", async () => {
    const { writable } = await import("svelte/store");
    return {
        currentVoiceSpaceStore: writable(undefined),
        soundBlockedStore: writable(new Set()),
        voiceChoiceStore: writable("talk"),
    };
});
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return { chatVisibilityStore: writable(false) };
});

const SAID =
    "Plan A keeps four stalls open on Friday and costs 40 KWD. Plan B opens six, but the generator must be booked today.";

describe("the words above a Brick", () => {
    afterEach(() => vi.useRealTimers());

    it("are two short lines at a time, with every word in order", () => {
        const pages = captionPages(SAID);
        expect(pages.every((page) => page.length <= 2)).toBe(true);
        expect(pages.flat().every((line) => line.length <= 30)).toBe(true);
        expect(pages.flat().join(" ")).toBe(SAID);
    });

    it("cuts words longer than a line without losing a character", () => {
        const long = "汉".repeat(70);
        const pages = captionPages(long);
        expect(pages.flat().join("")).toBe(long);
        expect(pages).toHaveLength(2);
        expect(captionPages("   ")).toEqual([]);
    });

    it("move on while it speaks, hide while the chat is open, and go when it stops", () => {
        vi.useFakeTimers();
        const source = writable<CaptionSpeech | undefined>(undefined);
        const target = { showSpokenWords: vi.fn(), hideSpokenWords: vi.fn() };
        const stop = vi.fn();
        const end = startBrickCaptions(() => target, source);
        const speech = { botSpaceUserId: "room_9", said: SAID, shown: true, stop };
        const pages = captionPages(SAID);

        source.set(speech);
        expect(target.showSpokenWords).toHaveBeenLastCalledWith(pages[0], expect.any(Function));
        vi.advanceTimersByTime(captionPageMs(pages[0]));
        expect(target.showSpokenWords).toHaveBeenLastCalledWith(pages[1], expect.any(Function));

        // Stop speaking beside the words is one tap
        target.showSpokenWords.mock.calls.at(-1)![1]();
        expect(stop).toHaveBeenCalledOnce();

        source.set({ ...speech, shown: false });
        expect(target.hideSpokenWords).toHaveBeenCalledOnce();
        source.set(speech);
        // The same words again do not start over
        expect(target.showSpokenWords).toHaveBeenLastCalledWith(pages[1], expect.any(Function));

        source.set(undefined);
        expect(target.hideSpokenWords).toHaveBeenCalledTimes(2);
        end();
    });
});

describe("who reads a reply above the Brick", () => {
    const set = <T>(store: unknown, value: T) => (store as { set: (value: T) => void }).set(value);
    const here = (state: string) => set(currentVoiceSpaceStore, { bot: { spaceUserId: "room_9", state } });
    const asks = () => readsAboveBrick("room_9", "bubble-1", true);

    it("is only someone who hears it now, with the Brick on the map and no call", () => {
        here("on");
        expect(asks()).toBe(true);
        expect(readsAboveBrick("room_9", "bubble-1", false)).toBe(false);
        set(voiceChoiceStore, "speak_and_read");
        expect(asks()).toBe(false);
        set(voiceChoiceStore, "type_and_listen");
        expect(asks()).toBe(true);
        set(soundBlockedStore, new Set(["room_9"]));
        expect(asks()).toBe(false);
        set(soundBlockedStore, new Set());
        here("paused");
        expect(asks()).toBe(false);
    });
});
