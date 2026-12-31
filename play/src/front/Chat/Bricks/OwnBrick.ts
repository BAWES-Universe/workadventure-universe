import { get } from "svelte/store";

/**
 * The Brick a "Make something" button talks to: the guests' one for a guest; otherwise the person's Brick of that name,
 * else their default, else the first one that is on. Loaded only when the button is pressed.
 */
export async function ownBrickId(signedIn: boolean, preferredName?: string): Promise<string> {
    if (!signedIn) return (await import("./GuestBrick")).GUEST_BRICK_ID;
    const { loadMyBricks, myBricksStore } = await import("./MyBricksStore");
    if (!get(myBricksStore)) await loadMyBricks();
    const bricks = get(myBricksStore)?.filter((brick) => brick.enabled);
    const brick = bricks?.find((b) => b.name === preferredName) ?? bricks?.find((b) => b.isDefault) ?? bricks?.[0];
    if (!brick) throw new Error("No Brick");
    return brick.id;
}
