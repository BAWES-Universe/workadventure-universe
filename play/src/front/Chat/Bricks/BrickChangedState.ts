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
    // Words this card cannot put back: offering Undo would claim everything is back when it is not
    if (changed.personality && "long" in changed.personality) return "since";
    const parts: Array<[ChangedPart, string]> = [];
    if (changed.name) parts.push([changed.name, card.name]);
    if (changed.look) parts.push([changed.look, card.characterTextureId ?? DEFAULT_BRICK_LOOK]);
    if (changed.personality) {
        if (instructions === undefined) return "since";
        parts.push([changed.personality, instructions]);
    }
    if (parts.every(([part, now]) => now === part.after)) return "done";
    const was = (part: ChangedPart) => (part === changed.look ? part.before ?? DEFAULT_BRICK_LOOK : part.before ?? "");
    return parts.every(([part, now]) => now === was(part)) ? "undone" : "since";
}

/**
 * The save that puts the card's parts back as they were, or as the card made them. It names what it expects to replace, so
 * it changes nothing when something else changed the Brick meanwhile.
 */
export function changeTo(changed: BrickChanged, side: "before" | "after"): BrickChange {
    if (changed.personality && "long" in changed.personality) throw new Error("Missing previous instructions");
    const from = side === "before" ? "after" : "before";
    const change: BrickChange = {};
    const expected: NonNullable<BrickChange["expected"]> = {};
    const name = changed.name?.[side];
    if (name) {
        change.name = name;
        expected.name = changed.name?.[from] ?? undefined;
    }
    if (changed.look) {
        change.characterTextureId = changed.look[side] ?? DEFAULT_BRICK_LOOK;
        expected.characterTextureId = changed.look[from] ?? DEFAULT_BRICK_LOOK;
    }
    if (changed.personality) {
        change.chatInstructions = changed.personality[side] ?? "";
        expected.chatInstructions = changed.personality[from] ?? "";
    }
    return { ...change, expected };
}

/** What the card shows of a personality: what was added under the old words, or the new words when they were rewritten. */
export function addedWords(part: ChangedPart): string {
    const before = part.before?.trim() ?? "";
    const after = part.after.trim();
    return before && after.startsWith(before + "\n\n") ? after.slice(before.length).trim() : after;
}
