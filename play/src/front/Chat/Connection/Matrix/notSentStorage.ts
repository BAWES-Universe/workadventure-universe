/**
 * Where this device keeps the messages that were not sent (see `NotSentOutbox`): one entry per message, so two tabs on the same chat
 * never write over each other's. An entry is written once, by the tab the message was sent from, and taken away when the message is
 * deleted or did go: a tab that finds the entry of its message gone knows that it is over, and no tab ever writes it back. Apart from
 * the outbox itself so that signing out can clear it without loading the chat.
 */
const PREFIX = "universe-chat-not-sent:";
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

function chatPrefix(userId: string, roomId: string): string {
    // A list, so that no id can run into the next one
    return `${PREFIX}${JSON.stringify([userId, roomId])}:`;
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
                const event = readEntry(key);
                return event ? [[key.slice(prefix.length), event]] : [];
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

export function removeNotSent(userId: string, roomId: string, txnId: string): void {
    try {
        localStorage.removeItem(chatPrefix(userId, roomId) + txnId);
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

/**
 * Calls back when another tab changes what is kept for a chat (with the transaction id of an entry it took away), or signs out.
 * Returns how to stop.
 */
export function onNotSentElsewhere(userId: string, roomId: string, changed: (takenAway?: string) => void): () => void {
    const prefix = chatPrefix(userId, roomId);
    const onStorage = (event: StorageEvent) => {
        if (event.key === SIGNED_OUT_KEY) changed();
        else if (event.key?.startsWith(prefix)) {
            changed(event.newValue === null ? event.key.slice(prefix.length) : undefined);
        }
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
            if (key.startsWith(PREFIX) || key.startsWith(SDK_PREFIX)) localStorage.removeItem(key);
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
