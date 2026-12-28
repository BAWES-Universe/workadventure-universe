import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    askComposerToType,
    composerWordsStore,
    COMPOSER_WORDS_TTL_MS,
    takeComposerWords,
} from "../../../Stores/ComposerWordsStore";

describe("words another screen asks a message box to hold", () => {
    afterEach(() => vi.useRealTimers());

    it("gives them once, only to the chat they are for, and not long after", () => {
        askComposerToType("!a:test", "Change my goal “x”:");
        expect(takeComposerWords(get(composerWordsStore), "!b:test")).toBeUndefined();
        expect(takeComposerWords(get(composerWordsStore), "!a:test")).toBe("Change my goal “x”:");
        expect(takeComposerWords(get(composerWordsStore), "!a:test")).toBeUndefined();
        vi.useFakeTimers();
        askComposerToType("!a:test", "late");
        vi.advanceTimersByTime(COMPOSER_WORDS_TTL_MS + 1);
        expect(takeComposerWords(get(composerWordsStore), "!a:test")).toBeUndefined();
    });
});
