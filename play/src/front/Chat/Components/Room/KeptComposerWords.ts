/**
 * Words on their way into a chat's message box (an edited voice draft, words given back, words asked for from outside), kept until a box
 * of that chat has them: a box that is still reading its saved draft, or a chat switched away from meanwhile, never loses them. Kept for
 * this page only.
 */
import { spaceGenerationOf } from "./SendDestination";

const kept = new Map<string, string[]>();

/** The box these words are for: the chat's, and for the nearby chat only the stay in the space they were said in. */
export function composerWordsKey(room: { id: string }): string {
    return `${room.id}\n${spaceGenerationOf(room) ?? ""}`;
}

export function keepWords(key: string, words: string): void {
    kept.set(key, [...(kept.get(key) ?? []), words]);
}

/** What is kept for this box, in the order it was asked for. Taken: it is kept no longer. */
export function takeKeptWords(key: string): string[] {
    const words = kept.get(key) ?? [];
    kept.delete(key);
    return words;
}
