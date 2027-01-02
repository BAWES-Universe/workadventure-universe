import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import type { VideoBox } from "../../Space/Space";

/**
 * Whether this box's sound is nearby talk: a bubble or a meeting room, from someone who is not broadcasting. The
 * broadcaster may also stand next to us, and is never turned down.
 */
export function isNearbyTalk(box: VideoBox, live: readonly { spaceUserId: string }[]): boolean {
    return box.isConversation === true && !live.some((user) => user.spaceUserId === box.spaceUser.spaceUserId);
}

/** The volume a box plays at: the one chosen on their tile, turned down while a broadcast talks over nearby talk. */
export function playedVolume(
    box: VideoBox,
    chosen: Readable<number>,
    live: Readable<readonly { spaceUserId: string }[]>,
    nearbyVolume: Readable<number>
): Readable<number> {
    return derived([chosen, live, nearbyVolume], ([$chosen, $live, $nearbyVolume]) =>
        isNearbyTalk(box, $live) ? $chosen * $nearbyVolume : $chosen
    );
}
