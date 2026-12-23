import { get, writable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import type { SuggestionStatus } from "../../external-modules/bots/services/BotApiService";

/**
 * What became of each suggestion in this session, by its token, so the line under the answer and its sheet agree. Orbit keeps the
 * truth: it is read when a line is drawn and when the sheet opens. "Cancel" is remembered on this device only: nothing was sent.
 */
export const suggestionStates = writable<ReadonlyMap<string, SuggestionStatus>>(new Map());

const CANCELLED = "brickSuggestionCancelled";
const KEPT_CANCELLED = 50;
const mark = (token: string) => token.slice(-24);
const readCancelled = (): string[] => {
    try {
        const list: unknown = JSON.parse(localStorage.getItem(CANCELLED) ?? "[]");
        return Array.isArray(list) ? list.filter((one): one is string => typeof one === "string") : [];
    } catch {
        return [];
    }
};
export const cancelledSuggestions = writable<ReadonlySet<string>>(new Set(readCancelled()));
export const isCancelled = (cancelled: ReadonlySet<string>, token: string) => cancelled.has(mark(token));
export function cancelSuggestion(token: string): void {
    const list = [...readCancelled().filter((one) => one !== mark(token)), mark(token)].slice(-KEPT_CANCELLED);
    localStorage.setItem(CANCELLED, JSON.stringify(list));
    cancelledSuggestions.set(new Set(list));
}

/** Reads it from Orbit. Nothing changes when Orbit can't say. */
export async function readSuggestion(token: string): Promise<SuggestionStatus | undefined> {
    const status = await botApiService.brickSuggestionStatus(token);
    if (status) suggestionStates.update((now) => new Map([...now, [token, status]]));
    return status ?? get(suggestionStates).get(token);
}

/** Suggestions whose sheet already opened by itself this session: a line drawn again opens nothing. */
const opened = new Set<string>();
export function openOnce(token: string): boolean {
    if (opened.has(token)) return false;
    opened.add(token);
    return true;
}
