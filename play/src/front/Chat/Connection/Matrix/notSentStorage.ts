/**
 * Where this device keeps the messages that were not sent (see `NotSentOutbox`): one entry per message, so two tabs on the same chat
 * never write over each other's. An entry is written once, by the tab the message was sent from, and taken away when the message is
 * deleted or did go. That it is over is then said apart from it (`OVER_PREFIX`), and counts for more than the entry: a tab that has not
 * heard of it yet can still write one. Apart from the outbox itself so that signing out can clear it without loading the chat.
 */
const PREFIX = "universe-chat-not-sent:";
/** The transaction ids of the messages that are over, each with when, and nothing of what they said. */
const OVER_PREFIX = "universe-chat-not-sent-over:";
/** How long that is remembered at least. For longer while the SDK still has its own copy of the message. */
const OVER_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * Where the SDK itself saves the messages still on their way in a chat, by room (`pendingEventsKey` in its IndexedDB
 * store: check on any SDK upgrade).
 */
const SDK_PREFIX = "mx_pending_events_";
/** Changes at each sign-out, for every tab. */
const SIGNED_OUT_KEY = "universe-chat-not-sent-signed-out";

let signOuts = 0;

/**
 * Another one after each sign-out, in any tab: an outbox made before it writes nothing any more (a send that fails while or after
 * signing out is not kept).
 */
export function notSentGeneration(): string {
    let stored = "";
    try {
        stored = localStorage.getItem(SIGNED_OUT_KEY) ?? "";
    } catch {
        // Blocked storage: nothing is written anyway
    }
    return `${signOuts} ${stored}`;
}

function chatPrefix(userId: string, roomId: string, prefix = PREFIX): string {
    // A list, so that no id can run into the next one
    return `${prefix}${JSON.stringify([userId, roomId])}:`;
}

function readEntry(key: string): Record<string, unknown> | undefined {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
        return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
}

function sentAt(event: Record<string, unknown>): number {
    return typeof event.origin_server_ts === "number" ? event.origin_server_ts : 0;
}

/** What is kept for a chat, by transaction id, oldest first. Storage that is blocked or unreadable counts as nothing kept. */
export function readNotSent(userId: string, roomId: string): [string, Record<string, unknown>][] {
    try {
        const prefix = chatPrefix(userId, roomId);
        return Object.keys(localStorage)
            .filter((key) => key.startsWith(prefix))
            .flatMap((key): [string, Record<string, unknown>][] => {
                const txnId = key.slice(prefix.length);
                if (isNotSentOver(userId, roomId, txnId)) {
                    // Written by a tab that had not heard of it
                    localStorage.removeItem(key);
                    return [];
                }
                const event = readEntry(key);
                return event ? [[txnId, event]] : [];
            })
            .sort(([, a], [, b]) => sentAt(a) - sentAt(b));
    } catch {
        return [];
    }
}

/** Keeps a message for as long as the person is signed in. Says whether it did. */
export function writeNotSent(
    userId: string,
    roomId: string,
    txnId: string,
    event: object,
    generation: string
): boolean {
    if (generation !== notSentGeneration()) return false;
    try {
        localStorage.setItem(chatPrefix(userId, roomId) + txnId, JSON.stringify(event));
    } catch {
        // Storage can be full or blocked: the message is then kept only while the page is open
        return false;
    }
    // Another tab signed out between the check and the write: its clearing may have come before this entry
    if (generation === notSentGeneration()) return true;
    removeNotSent(userId, roomId, txnId);
    return false;
}

/** Deleted, or gone: said for every tab and for the next load, and the entry goes. */
export function endNotSent(userId: string, roomId: string, txnId: string, generation: string): void {
    // Signed out since: there is nothing left to say it about, and what is there may be the next person's
    const said = generation !== notSentGeneration() || sayOver(userId, roomId, txnId);
    removeNotSent(userId, roomId, txnId);
    // There was no room for it before
    if (!said) sayOver(userId, roomId, txnId);
    // Another tab signed out at that very moment
    if (generation !== notSentGeneration()) removeNotSent(userId, roomId, txnId, OVER_PREFIX);
}

function sayOver(userId: string, roomId: string, txnId: string): boolean {
    try {
        localStorage.setItem(chatPrefix(userId, roomId, OVER_PREFIX) + txnId, String(Date.now()));
        return true;
    } catch {
        return false;
    }
}

export function isNotSentOver(userId: string, roomId: string, txnId: string): boolean {
    try {
        return localStorage.getItem(chatPrefix(userId, roomId, OVER_PREFIX) + txnId) !== null;
    } catch {
        return false;
    }
}

/** Lets go what was said long ago to be over in a chat, unless the SDK could still read the message back. */
export function forgetOldOver(userId: string, roomId: string): void {
    try {
        const prefix = chatPrefix(userId, roomId, OVER_PREFIX);
        const savedBySdk = localStorage.getItem(SDK_PREFIX + roomId) ?? "";
        for (const key of Object.keys(localStorage)) {
            if (!key.startsWith(prefix) || Date.now() - Number(localStorage.getItem(key)) < OVER_KEPT_MS) continue;
            if (!savedBySdk.includes(JSON.stringify(key.slice(prefix.length)))) localStorage.removeItem(key);
        }
    } catch {
        // Blocked storage holds nothing of ours
    }
}

export function removeNotSent(userId: string, roomId: string, txnId: string, prefix = PREFIX): void {
    try {
        localStorage.removeItem(chatPrefix(userId, roomId, prefix) + txnId);
    } catch {
        // Blocked storage holds nothing of ours
    }
}

/** Takes away what the SDK saved of a chat's messages still on their way. */
export function removeSavedBySdk(roomId: string): void {
    try {
        localStorage.removeItem(SDK_PREFIX + roomId);
    } catch {
        // Blocked storage holds nothing of ours
    }
}

export function hasNotSent(userId: string, roomId: string, txnId: string): boolean {
    try {
        return localStorage.getItem(chatPrefix(userId, roomId) + txnId) !== null;
    } catch {
        return false;
    }
}

/** Calls back when another tab changes what is kept for a chat, or signs out. Returns how to stop. */
export function onNotSentElsewhere(userId: string, roomId: string, changed: () => void): () => void {
    const prefixes = [chatPrefix(userId, roomId), chatPrefix(userId, roomId, OVER_PREFIX)];
    const onStorage = ({ key }: StorageEvent) => {
        if (key === SIGNED_OUT_KEY || prefixes.some((prefix) => key?.startsWith(prefix))) changed();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
}

/** Signing out: nothing that was not sent, or is still on its way, stays on the device for whoever uses it next. */
export function forgetNotSentMessages(): void {
    signOuts++;
    // Said before the clearing, so that a tab writing at this moment finds out (see `writeNotSent`)
    const said = saySignedOut();
    try {
        for (const key of Object.keys(localStorage)) {
            if ([PREFIX, OVER_PREFIX, SDK_PREFIX].some((prefix) => key.startsWith(prefix)))
                localStorage.removeItem(key);
        }
    } catch {
        // Blocked storage holds nothing of ours
    }
    // There was no room for it before
    if (!said) saySignedOut();
}

function saySignedOut(): boolean {
    try {
        localStorage.setItem(SIGNED_OUT_KEY, `${Date.now()}-${Math.random()}`);
        return true;
    } catch {
        return false;
    }
}
