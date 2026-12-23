/**
 * A Brick's words above it (its voice setting "Where its words show: Above it"): which of its replies leave the chat
 * closed, and the two short lines at a time drawn over it on the map while they are said, with Stop speaking beside them.
 * The chat keeps every word, as always.
 */
import type { Readable } from "svelte/store";
import { derived, get } from "svelte/store";
import { isCallSpaceName } from "@workadventure/shared-utils/src/Space/callSpaceName";
import { chatVisibilityStore } from "../../Stores/ChatStore";
import { currentVoiceSpaceStore, soundBlockedStore, voiceChoiceStore } from "./VoiceBots";
import { choiceHearsBot } from "./VoiceMode";

const LINES = 2;
const LINE_CHARS = 30;
/** About how fast a voice reads: nothing says when each word is heard, so the lines move on at this pace. */
const CHARS_PER_SECOND = 15;
const MIN_PAGE_MS = 1500;

/** The words in pages of two short lines, in order and with none left out. */
export function captionPages(said: string, lineChars: number = LINE_CHARS): string[][] {
    const lines: string[] = [];
    let line = "";
    for (const word of said.split(/\s+/).filter(Boolean)) {
        if (line && line.length + 1 + word.length <= lineChars) {
            line += ` ${word}`;
            continue;
        }
        if (line) lines.push(line);
        // A word longer than a line (or a language with no spaces) is cut into lines, never inside a character
        const characters = Array.from(word);
        while (characters.length > lineChars) lines.push(characters.splice(0, lineChars).join(""));
        line = characters.join("");
    }
    if (line) lines.push(line);
    const pages: string[][] = [];
    for (let i = 0; i < lines.length; i += LINES) pages.push(lines.slice(i, i + LINES));
    return pages;
}

export function captionPageMs(page: readonly string[]): number {
    return Math.max(MIN_PAGE_MS, (page.join(" ").length * 1000) / CHARS_PER_SECOND);
}

/**
 * Whether this person reads this Brick's reply above it, so the chat is not opened for it: they hear the Brick now (their
 * choice, its voice on, sound not blocked), and it is on the map in a bubble or meeting room. Anyone else gets the chat
 * as before.
 */
export function readsAboveBrick(botSpaceUserId: string, spaceName: string, onMap: boolean): boolean {
    if (!onMap || isCallSpaceName(spaceName)) return false;
    if (!choiceHearsBot(get(voiceChoiceStore)) || get(soundBlockedStore).has(botSpaceUserId)) return false;
    const bot = get(currentVoiceSpaceStore)?.bot;
    return bot?.spaceUserId === botSpaceUserId && bot.state === "on";
}

/** What is being said above a Brick now; `shown` is false while the chat is open (the words are there). */
export interface CaptionSpeech {
    botSpaceUserId: string;
    said: string;
    shown: boolean;
    stop: () => void;
}

export const captionSpeechStore: Readable<CaptionSpeech | undefined> = derived(
    [currentVoiceSpaceStore, voiceChoiceStore, soundBlockedStore, chatVisibilityStore],
    ([$view, $choice, $blocked, $chatOpen]) => {
        const bot = $view?.call ? undefined : $view?.bot;
        if (!$view || !bot?.speaking || !bot.said) return undefined;
        if (!choiceHearsBot($choice) || $blocked.has(bot.spaceUserId)) return undefined;
        return {
            botSpaceUserId: bot.spaceUserId,
            said: bot.said,
            shown: !$chatOpen,
            stop: () => $view.stopSpeaking(bot.spaceUserId),
        };
    }
);

/** The Brick on the map, as far as its caption goes. */
export interface CaptionTarget {
    showSpokenWords(lines: readonly string[], onStop: () => void): void;
    hideSpokenWords(): void;
}

/** Draws what is being said over the Brick it comes from. Returns the function that ends it. */
export function startBrickCaptions(
    find: (botSpaceUserId: string) => CaptionTarget | undefined,
    source: Readable<CaptionSpeech | undefined> = captionSpeechStore
): () => void {
    let current: CaptionSpeech | undefined;
    let pages: string[][] = [];
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let drawn: CaptionTarget | undefined;

    const hide = () => {
        drawn?.hideSpokenWords();
        drawn = undefined;
    };
    const draw = () => {
        const speech = current;
        const target = speech?.shown && pages[index] ? find(speech.botSpaceUserId) : undefined;
        if (drawn !== target) hide();
        if (!speech || !target) return;
        target.showSpokenWords(pages[index], () => speech.stop());
        drawn = target;
    };
    // The pages move on also while the chat is open: closing it shows the lines being said, not the first ones
    const turn = () => {
        clearTimeout(timer);
        if (index >= pages.length - 1) return;
        timer = setTimeout(() => {
            index++;
            draw();
            turn();
        }, captionPageMs(pages[index]));
    };

    const unsubscribe = source.subscribe((speech) => {
        const fresh = speech?.said !== current?.said || speech?.botSpaceUserId !== current?.botSpaceUserId;
        current = speech;
        if (fresh) {
            pages = speech ? captionPages(speech.said) : [];
            index = 0;
            turn();
        }
        draw();
    });

    return () => {
        unsubscribe();
        clearTimeout(timer);
        hide();
    };
}
