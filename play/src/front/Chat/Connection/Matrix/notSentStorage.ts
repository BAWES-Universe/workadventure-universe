/**
 * Where this device keeps the messages that were not sent (see `NotSentOutbox`), one entry per account and chat. Apart from the
 * outbox itself so that signing out can clear it without loading the chat.
 */
const PREFIX = "universe-chat-not-sent:";

/** Rises at each sign-out: an outbox made before it writes nothing any more (a send that fails while signing out is not kept). */
let generation = 0;

export function notSentGeneration(): number {
    return generation;
}

/** What is kept for a chat. Storage that is blocked or holds something unreadable counts as nothing kept. */
export function readNotSent(userId: string, roomId: string): Record<string, unknown>[] {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(`${PREFIX}${userId}:${roomId}`) ?? "[]");
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
            : [];
    } catch {
        return [];
    }
}

export function writeNotSent(userId: string, roomId: string, events: object[]): void {
    try {
        const key = `${PREFIX}${userId}:${roomId}`;
        if (events.length === 0) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(events));
    } catch {
        // Storage can be full or blocked: the messages are then kept only while the page is open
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
