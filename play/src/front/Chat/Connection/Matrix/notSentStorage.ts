/**
 * Where this device keeps the messages that were not sent (see `NotSentOutbox`): one entry per message, so two tabs on the same chat
 * never write over each other's. Apart from the outbox itself so that signing out can clear it without loading the chat.
 */
const PREFIX = "universe-chat-not-sent:";

/** Rises at each sign-out: an outbox made before it writes nothing any more (a send that fails while signing out is not kept). */
let generation = 0;

export function notSentGeneration(): number {
    return generation;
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

export function writeNotSent(userId: string, roomId: string, txnId: string, event: object): void {
    try {
        localStorage.setItem(chatPrefix(userId, roomId) + txnId, JSON.stringify(event));
    } catch {
        // Storage can be full or blocked: the message is then kept only while the page is open
    }
}

export function removeNotSent(userId: string, roomId: string, txnId: string): void {
    try {
        localStorage.removeItem(chatPrefix(userId, roomId) + txnId);
    } catch {
        // Blocked storage holds nothing of ours
    }
}

/** Signing out: nothing that was not sent stays on the device for whoever uses it next. */
export function forgetNotSentMessages(): void {
    generation++;
    try {
        for (const key of Object.keys(localStorage)) {
            if (key.startsWith(PREFIX)) localStorage.removeItem(key);
        }
    } catch {
        // Blocked storage holds nothing of ours
    }
}
