import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import type { ForwardMaterial } from "./forward";

/** What the Forward sheet was asked to forward, from a message's menu. One sheet, drawn once for the whole game. */
export interface ForwardRequest {
    material: ForwardMaterial;
}

const request = writable<ForwardRequest | undefined>(undefined);
/** The request the open sheet is for; nothing when the sheet is closed. */
export const forwardRequest: Readable<ForwardRequest | undefined> = { subscribe: request.subscribe };

export function openForward(next: ForwardRequest): void {
    request.set(next);
}

export function closeForward(): void {
    request.set(undefined);
}
