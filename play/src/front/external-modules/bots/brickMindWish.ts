import { writable, type Readable } from "svelte/store";

/**
 * What the person came to the Brick's page to do from a card: from a "your key's model refused" card (key-refused message), pick another model or put
 * the Brick on Universe AI; from a reply-limit card, use their own AI key ("use-my-key"; the card used to open the room's Bot editor, the 28 Nov mobile bug). The page only OPENS to it: its Mind part opens (its "Runs on" cards and its AI keys button are where a key is picked or added),
 * and for Universe AI asks first; nothing is saved until the person presses there, so the card's button is never the change itself. Kept apart from OpenBrick so the Mind part reads it without the chat's stores.
 */
export type BrickMindWish = "pick-model" | "universe-ai" | "use-my-key";
type MindWish = { brickId: string; wish: BrickMindWish; at: number };
const mindWish = writable<MindWish | undefined>(undefined);
export const brickMindWish: Readable<MindWish | undefined> = { subscribe: mindWish.subscribe };

/** A wish the page did not take within this long (it could not load, the person went elsewhere) is let go, so it never opens a question days later. */
export const MIND_WISH_LIFETIME_MS = 60_000;

/** Asks the Mind part of this Brick's page to show this wish. */
export function askBrickMind(brickId: string, wish: BrickMindWish): void {
    mindWish.set({ brickId, wish, at: Date.now() });
}

/** The Mind part calls this when it has shown the wish for this Brick, once. Returns the wish, or undefined when it is for another Brick, already taken, or too old. */
export function takeBrickMindWish(brickId: string, now = Date.now()): BrickMindWish | undefined {
    let current: MindWish | undefined;
    mindWish.update((value) => {
        current = value;
        return value;
    });
    if (!current || current.brickId !== brickId) return undefined;
    mindWish.set(undefined);
    return now - current.at <= MIND_WISH_LIFETIME_MS ? current.wish : undefined;
}
