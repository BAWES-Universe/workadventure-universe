import type { Subscription } from "rxjs";
import { blackListManager } from "../../WebRtc/BlackListManager";
import type { BlackListManager } from "../../WebRtc/BlackListManager";
import { friendsStore } from "../Stores/FriendsStore";
import type { createFriendsStore } from "../Stores/FriendsStore";

let started: (() => void) | undefined;

/** Once per page: blocks and the friends list both outlive a room. */
export function ensureRequestBlockSync(): void {
    started ??= startRequestBlockSync();
}

/**
 * A Block also stops that person's friend requests, which only Orbit can do: every block and unblock made here (card,
 * chat, or lifted from another device) is told to it, and the blocks it kept are put back after a reload.
 */
export function startRequestBlockSync(
    store: Pick<ReturnType<typeof createFriendsStore>, "subscribe" | "act"> = friendsStore,
    blocks: BlackListManager = blackListManager
): () => void {
    /** What was last chosen on this page, per person: it wins over a list read before Orbit took it. */
    const chosen = new Map<string, boolean>();
    /** Choices Orbit has not answered yet (not connected, or the call failed). */
    const unsent = new Set<string>();
    const sending = new Set<string>();
    let restoring = false;

    function send(uuid: string): void {
        if (sending.has(uuid)) return;
        const block = chosen.get(uuid) === true;
        sending.add(uuid);
        // Any answer, a refusal too (no account to block), ends it; only a call that did not get through is tried again
        Promise.resolve()
            .then(() => store.act(uuid, block ? "block_requests" : "unblock_requests"))
            .then(() => {
                sending.delete(uuid);
                // Changed again while this one was on its way
                if ((chosen.get(uuid) === true) !== block) send(uuid);
                else unsent.delete(uuid);
            })
            .catch(() => sending.delete(uuid));
    }

    function choose(uuid: string, block: boolean): void {
        if (restoring) return;
        chosen.set(uuid, block);
        unsent.add(uuid);
        send(uuid);
    }

    const subscriptions: Subscription[] = [
        blocks.onBlockStream.subscribe((uuid) => choose(uuid, true)),
        blocks.onUnBlockStream.subscribe((uuid) => choose(uuid, false)),
    ];
    const unsubscribe = store.subscribe((state) => {
        if (state.status !== "ready") return;
        restoring = true;
        for (const uuid of state.list.requestBlocked) {
            if (!chosen.has(uuid)) blocks.blackList(uuid);
        }
        restoring = false;
        for (const uuid of unsent) send(uuid);
    });

    return () => {
        for (const subscription of subscriptions) subscription.unsubscribe();
        unsubscribe();
    };
}
