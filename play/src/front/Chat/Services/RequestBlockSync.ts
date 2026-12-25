import type { Readable } from "svelte/store";
import type { Subscription } from "rxjs";
import { blackListManager } from "../../WebRtc/BlackListManager";
import type { BlackListManager } from "../../WebRtc/BlackListManager";
import { friendsStore } from "../Stores/FriendsStore";
import { localUserStore } from "../../Connection/LocalUserStore";
import type { createFriendsStore } from "../Stores/FriendsStore";
import { unsentRequestBlocks } from "./UnsentRequestBlocks";
import type { UnsentRequestBlocks } from "./UnsentRequestBlocks";

/** How long a choice that did not get through waits before it is sent again; the last one repeats. */
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];

export interface RequestBlockSync {
    /** Chat blocks name people by chat address, also people who are away. Call it once the chat is there. */
    watchChatBlocks(ignored: Readable<string[]>): void;
    stop(): void;
}

let started: RequestBlockSync | undefined;

/** Once per page: blocks and the friends list both outlive a room. */
export function ensureRequestBlockSync(): RequestBlockSync {
    started ??= startRequestBlockSync();
    return started;
}

/**
 * A Block also stops that person's friend requests, which only Orbit can do: every block and unblock made here (card,
 * chat, or lifted from another device) is told to it, and the blocks it kept are put back after a reload. A choice it
 * has not answered yet is kept on this device and sent by the next page. A person is named by account id from the map,
 * and by chat address ("@...") from a chat.
 */
export function startRequestBlockSync(
    store: Pick<ReturnType<typeof createFriendsStore>, "subscribe" | "act"> = friendsStore,
    blocks: BlackListManager = blackListManager,
    device: UnsentRequestBlocks = unsentRequestBlocks(() => localUserStore.getLocalUser()?.uuid)
): RequestBlockSync {
    /** What was chosen here, per person, until a list agrees: it wins over a list read before Orbit took it. */
    const chosen = new Map<string, boolean>();
    /** Choices Orbit has not answered yet (not connected, or the call failed), oldest first, and sent in that order. */
    const unsent = new Set<string>();
    /** The same for the chat Blocks that were there when the page loaded: they wait for the choices made now. */
    const unsentSaved = new Set<string>();
    let sending = false;
    /** Blocks put back here from Orbit's list. */
    const restored = new Set<string>();
    let restoring = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    /** Refused for asking too often: only the timer tries again. */
    let limited = false;
    /** Choices an earlier page (or another tab) could not send yet. */
    const earlier = new Set<string>();

    for (const [who, block] of device.all()) {
        chosen.set(who, block);
        unsent.add(who);
        earlier.add(who);
        // It holds here already, whether or not Orbit answers
        if (block) blocks.blackList(who);
    }

    /** Another tab sent this choice, or the person chose again there: what is kept on the device is the last word. */
    function settledElsewhere(who: string, block: boolean): boolean {
        const kept = device.all().find(([one]) => one === who)?.[1];
        return kept === undefined ? earlier.has(who) : kept !== block;
    }

    /** Nothing more to tell from here: the next list says whether the Block stays. */
    function leaveToList(who: string): void {
        unsent.delete(who);
        unsentSaved.delete(who);
        earlier.delete(who);
        chosen.delete(who);
        if (blocks.isBlackListed(who)) restored.add(who);
    }

    function sendLater(): void {
        const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
        failures += 1;
        retry = setTimeout(() => {
            retry = undefined;
            sendAll();
        }, wait);
    }

    /** One at a time: someone with many chat Blocks sends them all on every load, and a full limit stops the rest. */
    function sendAll(): void {
        if (sending || retry !== undefined) return;
        sending = true;
        sendInTurn()
            .catch((e) => console.error(e))
            .finally(() => {
                sending = false;
                if (unsent.size + unsentSaved.size > 0) sendLater();
            });
    }

    async function sendInTurn(): Promise<void> {
        limited = false;
        const failed = new Set<string>();
        // In the order chosen. One person can be named twice (chat address, account id), so a later choice never overtakes
        // an opposite one under the other kind of name that did not get through: its retry would undo the later one. The
        // rest goes on, so one person Orbit keeps failing on does not hold up every Block after them.
        const overtakes = (who: string): boolean =>
            [...failed].some(
                (one) => one.startsWith("@") !== who.startsWith("@") && chosen.get(one) !== chosen.get(who)
            );
        for (;;) {
            const who = [...unsent, ...unsentSaved].find((one) => {
                if (failed.has(one)) return false;
                if (!overtakes(one)) return true;
                // Held back, so what comes after it may not overtake it either
                failed.add(one);
                return false;
            });
            if (who === undefined) break;
            const block = chosen.get(who) === true;
            if (settledElsewhere(who, block)) {
                leaveToList(who);
                continue;
            }
            try {
                // Any answer, a refusal too (no account to block), ends it; a call that did not get through is tried again
                // eslint-disable-next-line no-await-in-loop
                const answer = await store.act(who, block ? "block_requests" : "unblock_requests");
                if (answer.error === "rate_limited") throw new Error(answer.error);
                failures = 0;
                // Unless it changed again while this one was on its way
                if ((chosen.get(who) === true) !== block) continue;
                unsent.delete(who);
                unsentSaved.delete(who);
                device.sent(who, block);
                earlier.delete(who);
                // Chosen again in another tab, which tells Orbit itself
                if (settledElsewhere(who, block)) leaveToList(who);
            } catch (e) {
                failed.add(who);
                limited = e instanceof Error && e.message === "rate_limited";
                if (limited) break;
            }
        }
    }

    function choose(who: string, block: boolean, saved = false): void {
        if (restoring) return;
        chosen.set(who, block);
        unsent.delete(who);
        unsentSaved.delete(who);
        (saved ? unsentSaved : unsent).add(who);
        earlier.delete(who);
        // A chat Block is read from the chat again by the next page, which also knows if it was lifted since
        device.set(who, block && who.startsWith("@") ? undefined : block);
        sendAll();
    }

    const subscriptions: Subscription[] = [
        blocks.onBlockStream.subscribe((uuid) => choose(uuid, true)),
        blocks.onUnBlockStream.subscribe((uuid) => choose(uuid, false)),
    ];
    const unsubscribers: (() => void)[] = [];
    unsubscribers.push(
        store.subscribe((state) => {
            if (state.status !== "ready") return;
            const kept = new Set(state.list.requestBlocked);
            // Orbit took the choice and the list agrees: it is done with, and what changes elsewhere applies here again
            for (const [who, block] of chosen) {
                if (unsent.has(who) || unsentSaved.has(who) || kept.has(who) !== block) continue;
                chosen.delete(who);
                if (block && blocks.isBlackListed(who)) restored.add(who);
                else restored.delete(who);
            }
            restoring = true;
            for (const uuid of kept) {
                if (chosen.has(uuid) || blocks.isBlackListed(uuid)) continue;
                blocks.blackList(uuid);
                restored.add(uuid);
            }
            // Lifted somewhere else: the list no longer names them
            for (const uuid of restored) {
                if (kept.has(uuid) || chosen.has(uuid)) continue;
                restored.delete(uuid);
                blocks.cancelBlackList(uuid);
            }
            restoring = false;
            // Orbit answers again: no need to wait for the timer
            if (retry === undefined || limited) return;
            clearTimeout(retry);
            retry = undefined;
            sendAll();
        })
    );

    let watched: Readable<string[]> | undefined;

    // What an earlier page could not send
    if (unsent.size > 0) sendAll();

    return {
        watchChatBlocks(ignored) {
            if (watched === ignored) return;
            watched = ignored;
            let known = new Set<string>();
            // The first list that names anyone is what was saved before, not a choice made now
            let first = true;
            unsubscribers.push(
                ignored.subscribe((list) => {
                    const next = new Set(list);
                    // The first list includes Blocks made before Orbit was told of any
                    for (const chatId of next) if (!known.has(chatId)) choose(chatId, true, first);
                    for (const chatId of known) if (!next.has(chatId)) choose(chatId, false);
                    if (next.size > 0) first = false;
                    known = next;
                })
            );
        },
        stop() {
            for (const subscription of subscriptions) subscription.unsubscribe();
            for (const unsubscribe of unsubscribers) unsubscribe();
            clearTimeout(retry);
            retry = undefined;
        },
    };
}
