/**
 * Where this device keeps the messages that were not sent (see `NotSentOutbox`): one entry per message, so two tabs on the same chat
 * never write over each other's. One that was deleted or did go leaves a mark in its place (no words, only when), so another tab that
 * still has it neither writes it back nor sends it. Apart from the outbox itself so that signing out can clear it without loading the
 * chat.
 */
const PREFIX = "universe-chat-not-sent:";
/** Changes at each sign-out, for every tab. */
const SIGNED_OUT_KEY = "universe-chat-not-sent-signed-out";
/** How long the mark of a message that is over is kept: longer than a tab is likely to stay open with it. */
const OVER_FOR_MS = 7 * 24 * 60 * 60 * 1000;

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

function overAt(entry: Record<string, unknown> | undefined): number | undefined {
    return typeof entry?.over === "number" ? entry.over : undefined;
}

/** What is kept for a chat, by transaction id, oldest first. Storage that is blocked or unreadable counts as nothing kept. */
export function readNotSent(userId: string, roomId: string): [string, Record<string, unknown>][] {
    try {
        const prefix = chatPrefix(userId, roomId);
        return Object.keys(localStorage)
            .filter((key) => key.startsWith(prefix))
            .flatMap((key): [string, Record<string, unknown>][] => {
                const event = readEntry(key);
                const over = overAt(event);
                if (over !== undefined && Date.now() - over > OVER_FOR_MS) localStorage.removeItem(key);
                return event && over === undefined ? [[key.slice(prefix.length), event]] : [];
            })
            .sort(([, a], [, b]) => sentAt(a) - sentAt(b));
    } catch {
        return [];
    }
}

export function writeNotSent(userId: string, roomId: string, txnId: string, event: object): void {
    try {
        localStorage.setItem(chatPrefix(userId, roomId) + txnId, JSON.stringify(event));
    } catch {
        // Storage can be full or blocked: the message is then kept only while the page is open
    }
}

/** A kept message was deleted or did go. Nothing is written for one this device never kept. */
export function endNotSent(userId: string, roomId: string, txnId: string): void {
    const key = chatPrefix(userId, roomId) + txnId;
    const kept = readEntry(key);
    if (!kept || overAt(kept) !== undefined) return;
    try {
        localStorage.setItem(key, JSON.stringify({ over: Date.now() }));
    } catch {
        // No room even for the mark: at least the message goes
        localStorage.removeItem(key);
    }
}

/** Whether a kept message was deleted or did go, in this tab or another. */
export function isNotSentOver(userId: string, roomId: string, txnId: string): boolean {
    return overAt(readEntry(chatPrefix(userId, roomId) + txnId)) !== undefined;
}

/** Calls back when another tab changes what is kept for a chat. Returns how to stop. */
export function onNotSentElsewhere(userId: string, roomId: string, changed: () => void): () => void {
    const prefix = chatPrefix(userId, roomId);
    const onStorage = (event: StorageEvent) => {
        if (event.key?.startsWith(prefix)) changed();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
}

/** Signing out: nothing that was not sent stays on the device for whoever uses it next. */
export function forgetNotSentMessages(): void {
    signOuts++;
    try {
        for (const key of Object.keys(localStorage)) {
            if (key.startsWith(PREFIX)) localStorage.removeItem(key);
        }
        localStorage.setItem(SIGNED_OUT_KEY, `${Date.now()}-${Math.random()}`);
    } catch {
        // Blocked storage holds nothing of ours
    }
}
