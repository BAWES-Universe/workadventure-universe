import { writable, type Readable } from "svelte/store";

/** Words another screen asks a chat's message box to hold, for the person to finish and send ("Change" on a goal). */
export interface ComposerWords {
    roomId: string;
    words: string;
    /** When it was asked: only a recent ask is honoured, so an old one never lands in a box opened much later. */
    at: number;
}

export const COMPOSER_WORDS_TTL_MS = 30_000;

const asked = writable<ComposerWords | undefined>(undefined);
export const composerWordsStore: Readable<ComposerWords | undefined> = { subscribe: asked.subscribe };

export function askComposerToType(roomId: string, words: string): void {
    asked.set({ roomId, words, at: Date.now() });
}

/** The ask for this chat, taken once; undefined when there is none or it is old. */
export function takeComposerWords(ask: ComposerWords | undefined, roomId: string): string | undefined {
    if (!ask || ask.roomId !== roomId) return undefined;
    asked.set(undefined);
    return Date.now() - ask.at > COMPOSER_WORDS_TTL_MS ? undefined : ask.words;
}
