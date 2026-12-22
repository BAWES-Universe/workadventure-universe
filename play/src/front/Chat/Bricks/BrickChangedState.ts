import type { BrickChange } from "../../external-modules/bots/types";
import { DEFAULT_BRICK_LOOK, type BrickCard, type BrickChanged, type ChangedPart } from "./Brick";

/**
 * Where a "what changed" card stands: `done` while the Brick is still as the card left it (Undo is offered), `undone` while it
 * is back as it was before, `since` when something else changed it afterwards (nothing is offered: putting the old values back
 * would overwrite the newer ones).
 */
export function cardState(
    changed: BrickChanged,
    card: Pick<BrickCard, "name" | "characterTextureId">,
    instructions: string | undefined
): "done" | "undone" | "since" {
    const words = changed.personality && !("long" in changed.personality) ? changed.personality : undefined;
    const parts: Array<[ChangedPart, string]> = [];
    if (changed.name) parts.push([changed.name, card.name]);
    if (changed.look) parts.push([changed.look, card.characterTextureId ?? DEFAULT_BRICK_LOOK]);
    if (words) parts.push([words, instructions ?? ""]);
    // Only words too long to carry changed: there is nothing to put back from here
    if (parts.length === 0) return "since";
    if (parts.every(([part, now]) => now.trim() === part.after.trim())) return "done";
    const was = (part: ChangedPart) => (part === changed.look ? part.before ?? DEFAULT_BRICK_LOOK : part.before ?? "");
    return parts.every(([part, now]) => now.trim() === was(part).trim()) ? "undone" : "since";
}

/** The save that puts the card's parts back as they were, or as the card made them. */
export function changeTo(changed: BrickChanged, side: "before" | "after"): BrickChange {
    const change: BrickChange = {};
    const name = changed.name?.[side];
    if (name) change.name = name;
    if (changed.look) change.characterTextureId = changed.look[side] ?? DEFAULT_BRICK_LOOK;
    if (changed.personality && !("long" in changed.personality)) {
        change.chatInstructions = changed.personality[side] ?? "";
    }
    return change;
}

/** What the card shows of a personality: what was added under the old words, or the new words when they were rewritten. */
export function addedWords(part: ChangedPart): string {
    const before = part.before?.trim() ?? "";
    const after = part.after.trim();
    return before && after.startsWith(before) ? after.slice(before.length).trim() : after;
}
