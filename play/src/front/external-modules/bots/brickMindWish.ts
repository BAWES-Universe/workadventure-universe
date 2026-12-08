import { writable, type Readable } from "svelte/store";

/**
 * What the person came to the Brick's page to do from a "your key's model refused" card (key-refused message): pick another model, or put the
 * Brick on Universe AI. The page only OPENS to it: its Mind part opens, and for Universe AI asks first; nothing is saved until the person presses
 * there, so the card's button is never the change itself. Kept apart from OpenBrick so the Mind part reads it without the chat's stores.
 */
export type BrickMindWish = "pick-model" | "universe-ai";
const mindWish = writable<{ brickId: string; wish: BrickMindWish } | undefined>(undefined);
export const brickMindWish: Readable<{ brickId: string; wish: BrickMindWish } | undefined> = { subscribe: mindWish.subscribe };

/** Asks the Mind part of this Brick's page to show this wish. */
export function askBrickMind(brickId: string, wish: BrickMindWish): void {
    mindWish.set({ brickId, wish });
}

/** The Mind part calls this when it has shown the wish for this Brick, once. Returns the wish, or undefined when it is for another Brick or already taken. */
export function takeBrickMindWish(brickId: string): BrickMindWish | undefined {
    let current: { brickId: string; wish: BrickMindWish } | undefined;
    mindWish.update((value) => {
        current = value;
        return value;
    });
    if (!current || current.brickId !== brickId) return undefined;
    mindWish.set(undefined);
    return current.wish;
}
