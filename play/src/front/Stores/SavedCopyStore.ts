import { writable } from "svelte/store";
import type { ArtifactCard } from "../Artifacts/artifactCard";

/** A copy that was saved after the window it was made from was closed, for one quiet line that offers to open it. */
export const savedCopyStore = writable<ArtifactCard | undefined>(undefined);

/** Copies already opened, offered in their window or told about here: one copy is never told about twice. */
const seen = new Set<string>();

export function tellCopySaved(card: ArtifactCard): void {
    if (seen.has(card.id)) return;
    seen.add(card.id);
    savedCopyStore.set(card);
}

/** The person has the copy in front of them, or has put the line away. */
export function copySeen(id: string): void {
    seen.add(id);
    savedCopyStore.update((card) => (card?.id === id ? undefined : card));
}
