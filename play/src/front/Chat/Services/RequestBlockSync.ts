import type { Readable } from "svelte/store";
import type { Subscription } from "rxjs";
import { blackListManager } from "../../WebRtc/BlackListManager";
import type { BlackListManager } from "../../WebRtc/BlackListManager";
import { friendsStore } from "../Stores/FriendsStore";
import { localUserStore } from "../../Connection/LocalUserStore";
import type { createFriendsStore } from "../Stores/FriendsStore";
import { unsentRequestBlocks } from "./UnsentRequestBlocks";
import type { ChoiceFrom, UnsentRequestBlocks } from "./UnsentRequestBlocks";

/** How long a choice that did not get through waits before it is sent again; the last one repeats. */
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];

export interface RequestBlockSync {
    /**
     * Chat blocks name people by chat address, also people who are away. Call it once the chat is there. `loaded`: whether
     * the chat has read its list by now, which an empty one does not tell.
     */
    watchChatBlocks(ignored: Readable<string[]>, loaded?: () => boolean): void;
    stop(): void;
}

let started: { account: string | undefined; sync: RequestBlockSync } | undefined;

/**
 * Once per page and account: blocks and the friends list both outlive a room. Called as a room is joined, so the account is
 * the one this page is connected as; one that changed since starts again, with that account's own kept choices.
 */
export function ensureRequestBlockSync(): RequestBlockSync {
    const account = localUserStore.getLocalUser()?.uuid;
    if (started && started.account !== account) {
        started.sync.stop();
        started = undefined;
    }
    started ??= { account, sync: startRequestBlockSync() };
    return started.sync;
}

/** The choices kept for the account signed in now: another tab can sign in as someone else and rewrite that later. */
function keptForThisAccount(): UnsentRequestBlocks {
    const account = localUserStore.getLocalUser()?.uuid;
    return unsentRequestBlocks(() => account);
}

/**
 * A Block also stops that person's friend requests, which only Orbit can do: every block and unblock made here (card,
 * chat, or lifted from another device) is told to it, and the blocks it kept are put back after a reload. A choice it
 * has not answered yet is kept on this device and sent by the next page. A person is named by account id from the map,
 * and by chat address ("@...") from a chat.
 */
export function startRequestBlockSync(
    store: Pick<ReturnType<typeof createFriendsStore>, "subscribe" | "act" | "refresh"> = friendsStore,
    blocks: BlackListManager = blackListManager,
    device: UnsentRequestBlocks = keptForThisAccount()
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
    /** The last list from Orbit, and one no longer to be followed: it was read before a choice was left to the next. */
    let listed: string[] | undefined;
    let outdated: string[] | undefined;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    /** Refused for asking too often, or by a server too old to know it: only the timer tries again. */
    let limited = false;
    /** Counts the choices made per person, so an answer is only taken for the choice it was sent for. */
    const choices = new Map<string, number>();
    /**
     * When each was made (0: not known). Orbit knows that a chat address and an account id are one person, which this page
     * does not: it refuses a choice made before the opposite one, however late it arrives.
     */
    const madeAt = new Map<string, number>();
    /** Each one's place among the others, kept with it: a retry says the same. */
    const madeFrom = new Map<string, ChoiceFrom | undefined>();
    /** `readAt` of the last list from Orbit: what the person choosing here has seen. */
    let seen: number | undefined;
    /** The sign-outs there had been when each choice was taken up here. */
    const madeUnder = new Map<string, string>();

    for (const [who, block] of device.all()) {
        chosen.set(who, block);
        unsent.add(who);
        madeUnder.set(who, device.signOuts());
        madeAt.set(who, device.chosenAt(who) ?? 0);
        madeFrom.set(who, device.from(who));
        // It holds here already, whether or not Orbit answers
        if (block) blocks.blackList(who);
    }

    /** The person chose the other way since, in another tab: what is kept on the device is the last word. */
    function overtakenElsewhere(who: string, block: boolean): boolean {
        const kept = device.latest(who);
        return kept !== undefined && kept !== block;
    }

    /** Nothing more to tell from here: a list read from now on says whether the Block stays. */
    function leaveToList(who: string): void {
        unsent.delete(who);
        unsentSaved.delete(who);
        chosen.delete(who);
        if (blocks.isBlackListed(who)) restored.add(who);
        outdated = listed;
        store.refresh();
    }

    /** The account signed out since, here or in another tab. What still waits is kept, and the next sign-in sends it. */
    function signedOutSince(who: string): boolean {
        return device.signOuts() !== madeUnder.get(who);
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
                if (!stopped && unsent.size + unsentSaved.size > 0) sendLater();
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
        // Stopped (another account took over): nothing of this one goes out after that
        while (!stopped) {
            const who = [...unsent, ...unsentSaved].find((one) => {
                if (failed.has(one)) return false;
                if (!overtakes(one)) return true;
                // Held back, so what comes after it may not overtake it either
                failed.add(one);
                return false;
            });
            if (who === undefined) break;
            const block = chosen.get(who) === true;
            // Sending it now could undo a later choice whose note the sign-out took away
            if (signedOutSince(who)) {
                // An unblock nothing on the device stands for any more must not decide what this page shows either
                if (!block && !who.startsWith("@") && device.latest(who) !== block) leaveToList(who);
                else {
                    unsent.delete(who);
                    unsentSaved.delete(who);
                }
                continue;
            }
            if (overtakenElsewhere(who, block)) {
                leaveToList(who);
                continue;
            }
            const sent = choices.get(who);
            const from = madeFrom.get(who);
            try {
                // Any answer, a refusal too (no account to block), ends it; a call that did not get through is tried again
                // eslint-disable-next-line no-await-in-loop
                const answer = await store.act(
                    who,
                    block ? "block_requests" : "unblock_requests",
                    madeAt.get(who),
                    from && { device: from.device, seq: from.seq, seen: from.seen }
                );
                // An older server does not know the choice yet: it is kept, as one refused for asking too often is
                if (answer.error === "rate_limited" || answer.error === "unknown_action") throw new Error(answer.error);
                failures = 0;
                // Unless it was chosen again while this one was on its way
                if (choices.get(who) !== sent) continue;
                // Looked at before this answer takes it off the device: another tab may have had the later word meanwhile
                // Refused as older than the opposite choice: made about them under the other kind of name, or on another device
                const overtaken = overtakenElsewhere(who, block) || answer.error === "superseded";
                unsent.delete(who);
                unsentSaved.delete(who);
                device.sent(who, block, from, signedOutSince(who));
                if (overtaken) leaveToList(who);
            } catch (e) {
                failed.add(who);
                limited = e instanceof Error && (e.message === "rate_limited" || e.message === "unknown_action");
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
        choices.set(who, (choices.get(who) ?? 0) + 1);
        madeUnder.set(who, device.signOuts());
        // One that was there when the page loaded is as old as what this device noted of it, if anything
        const noted = saved && device.latest(who) === block;
        const at = saved ? (noted ? device.chosenAt(who) ?? 0 : 0) : Date.now();
        madeAt.set(who, at);
        const from = saved ? (noted ? device.from(who) : undefined) : { ...device.next(), seen };
        madeFrom.set(who, from);
        // A chat Block is read from the chat again by the next page, which also knows if it was lifted since
        device.set(who, block, block && who.startsWith("@"), at, from);
        sendAll();
    }

    const subscriptions: Subscription[] = [
        blocks.onBlockStream.subscribe((uuid) => choose(uuid, true)),
        blocks.onUnBlockStream.subscribe((uuid) => choose(uuid, false)),
    ];
    const unsubscribers: (() => void)[] = [];
    /** Brings the blocks here in line with what Orbit's list names, leaving alone what was chosen here and not yet agreed. */
    function follow(kept: Set<string>): void {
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
    }

    unsubscribers.push(
        store.subscribe((state) => {
            if (state.status !== "ready") return;
            seen = state.list.readAt;
            listed = state.list.requestBlocked;
            if (listed !== outdated) follow(new Set(listed));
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
        watchChatBlocks(ignored, loaded = () => false) {
            if (watched === ignored) return;
            watched = ignored;
            let known = new Set<string>();
            // The first list read, or the first that names anyone, is what was saved before, not a choice made now
            let first = true;
            unsubscribers.push(
                ignored.subscribe((list) => {
                    const next = new Set(list);
                    // The first list includes Blocks made before Orbit was told of any
                    for (const chatId of next) if (!known.has(chatId)) choose(chatId, true, first);
                    for (const chatId of known) if (!next.has(chatId)) choose(chatId, false);
                    if (next.size > 0 || loaded()) first = false;
                    known = next;
                })
            );
        },
        stop() {
            stopped = true;
            for (const subscription of subscriptions) subscription.unsubscribe();
            for (const unsubscribe of unsubscribers) unsubscribe();
            clearTimeout(retry);
            retry = undefined;
        },
    };
}
