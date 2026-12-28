import { writable } from "svelte/store";
import type { Readable } from "svelte/store";

/**
 * Which watch a tapped "Change the most" asked for, until its row takes it. Kept apart from OpenGoals so the row that
 * takes it needs nothing of the chat.
 */
const asked = writable<string | undefined>(undefined);
export const wakeMaxRequest: Readable<string | undefined> = { subscribe: asked.subscribe };

export function askWakeMax(itemId: string): void {
    asked.set(itemId);
}

export function takeWakeMaxRequest(): void {
    asked.set(undefined);
}
