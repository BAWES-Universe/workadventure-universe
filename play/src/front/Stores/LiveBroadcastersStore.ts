import type { Readable } from "svelte/store";
import { derived, readable } from "svelte/store";
import { BROADCAST_NEARBY_VOLUME } from "../Enum/EnvironmentVariable";
import type { SpaceUserExtended } from "../Space/SpaceInterface";
import { blackListManager } from "../WebRtc/BlackListManager";
import { megaphoneSpacesStore } from "./MegaphoneStore";

/** Ticks when someone is blocked or unblocked, so what we say about who is live follows. */
const blockChangedStore = readable(0, (set) => {
    let changes = 0;
    const subscriptions = [blackListManager.onBlockStream, blackListManager.onUnBlockStream].map((stream) =>
        stream.subscribe(() => set(++changes))
    );
    return () => subscriptions.forEach((subscription) => subscription.unsubscribe());
});

/** Everyone else live on a broadcast we receive (this room, this world, the universe), not counting blocked people. */
export const liveBroadcastersStore: Readable<SpaceUserExtended[]> = derived(
    [megaphoneSpacesStore, blockChangedStore],
    ([$spaces], set: (value: SpaceUserExtended[]) => void) => {
        const perSpace = [...$spaces.values()].map((space) =>
            // A broadcast space lists only the people who are live in it.
            derived(space.usersStore, ($users) =>
                [...$users.values()].filter((user) => user.spaceUserId !== space.mySpaceUserId)
            )
        );
        if (perSpace.length === 0) {
            set([]);
            return undefined;
        }
        return derived(perSpace, (lists) => {
            const byId = new Map<string, SpaceUserExtended>();
            for (const user of lists.flat()) {
                if (!blackListManager.isBlackListed(user.uuid)) byId.set(user.spaceUserId, user);
            }
            return [...byId.values()];
        }).subscribe(set);
    },
    []
);

/** How loud nearby talk plays right now, as a share of each person's own volume. */
export const nearbyTalkVolumeStore: Readable<number> = derived(liveBroadcastersStore, ($live) =>
    $live.length > 0 ? BROADCAST_NEARBY_VOLUME : 1
);
