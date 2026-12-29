import * as Sentry from "@sentry/svelte";
import type { Readable } from "svelte/store";
import { derived, writable } from "svelte/store";

/**
 * A voice message its sender deletes for everyone (game #2044) is two removals: the message, and its file on the chat
 * server. What is left to do is kept on this device until both are done, so a page that closes, or a file that would not
 * go, is taken up again and is never shown as finished. Only the addresses are kept, nothing of what was said.
 */
const PREFIX = "universe-chat-file-removal:";

/** "failed": the file is not confirmed gone. "left": it is, and the message would not delete. */
export type RemovalState = "removing" | "failed" | "left";

interface Removal {
    roomId: string;
    file: string;
}

/** The part of the chat client that finishing a removal needs. */
export interface RemovalClient {
    getUserId(): string | null;
    getAccessToken(): string | null;
    fetchRoomEvent(roomId: string, eventId: string): Promise<{ unsigned?: { redacted_because?: unknown } }>;
    redactEvent(roomId: string, eventId: string): Promise<unknown>;
}

const states = writable(new Map<string, RemovalState>());
/** For this page only, when the device keeps nothing (storage full or blocked). */
const unkept = new Map<string, Removal>();
const running = new Set<string>();

export function removalStateOf(eventId: string): Readable<RemovalState | undefined> {
    return derived(states, ($states) => $states.get(eventId));
}

function setState(eventId: string, value: RemovalState | undefined): void {
    states.update(($states) => {
        const next = new Map($states);
        if (value === undefined) next.delete(eventId);
        else next.set(eventId, value);
        return next;
    });
}

// A list, so that no id can run into the next one
const prefixOf = (userId: string) => `${PREFIX}${JSON.stringify([userId])}:`;

function read(userId: string, eventId: string): Removal | undefined {
    try {
        const kept = JSON.parse(localStorage.getItem(prefixOf(userId) + eventId) ?? "null") as Removal | null;
        if (typeof kept?.file === "string" && typeof kept.roomId === "string") return kept;
    } catch {
        // Blocked or unreadable storage counts as nothing kept
    }
    return unkept.get(eventId);
}

/** Keeps what is left to do, and says whether the device did. */
function keep(userId: string, eventId: string, removal: Removal): boolean {
    try {
        localStorage.setItem(prefixOf(userId) + eventId, JSON.stringify(removal));
        return true;
    } catch {
        unkept.set(eventId, removal);
        return false;
    }
}

function forget(userId: string, eventId: string): void {
    unkept.delete(eventId);
    try {
        localStorage.removeItem(prefixOf(userId) + eventId);
    } catch {
        // Blocked storage holds nothing of ours
    }
}

/** Signing out: no address of anyone's recording stays on the device for whoever uses it next. */
export function forgetFileRemovals(): void {
    unkept.clear();
    states.set(new Map());
    try {
        for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    } catch {
        // Blocked storage holds nothing of ours
    }
}

/** The address of a message's file. In an encrypted chat it comes inside `file`. */
function fileOf(content: Record<string, unknown>): string | undefined {
    const encrypted = content.file as { url?: unknown } | undefined;
    const file = typeof content.url === "string" ? content.url : encrypted?.url;
    return typeof file === "string" ? file : undefined;
}

async function run(
    userId: string,
    eventId: string,
    removal: Removal,
    accessToken: () => string | null,
    afterFirstTry: () => void,
    deleteMessage?: () => Promise<void>
): Promise<void> {
    if (running.has(eventId)) return;
    running.add(eventId);
    setState(eventId, "removing");
    try {
        // A message that will not delete does not hold the file back
        const messageDeleted =
            (await deleteMessage?.().then(
                () => true,
                (error: unknown) => {
                    console.error(error);
                    return false;
                }
            )) ?? true;
        // Loaded when needed: it takes the page's own address and sign-in, which reading a message does not
        const { removeSentFile } = await import("./KeyNoteFile");
        await removeSentFile(removal.file, accessToken, afterFirstTry);
        if (!messageDeleted) {
            setState(eventId, "left");
            return;
        }
        forget(userId, eventId);
        setState(eventId, undefined);
    } catch (error) {
        console.error(error);
        Sentry.captureException(error);
        setState(eventId, "failed");
        afterFirstTry();
    } finally {
        running.delete(eventId);
    }
}

/** "Delete for everyone", tapped. The message goes at once; its file is asked for until it is gone. */
export function removeVoiceMessage(message: {
    userId: string;
    roomId: string;
    eventId: string;
    content: Record<string, unknown>;
    accessToken: () => string | null;
    deleteMessage: () => void;
}): void {
    const { userId, roomId, eventId, deleteMessage } = message;
    // Kept from an earlier try: by now the message may be deleted, and its content empty
    const file = read(userId, eventId)?.file ?? fileOf(message.content);
    if (file === undefined) {
        deleteMessage();
        return;
    }
    const removal = { roomId, file };
    let waiting = !keep(userId, eventId, removal);
    if (!waiting) deleteMessage();
    // Where the device kept nothing, deleting the message would lose the address: it waits for the first try
    const afterFirstTry = () => {
        if (!waiting) return;
        waiting = false;
        deleteMessage();
    };
    run(userId, eventId, removal, message.accessToken, afterFirstTry).catch((error) => console.error(error));
}

/** Takes up what an earlier page did not finish, once the chat is loaded. */
export function resumeFileRemovals(client: RemovalClient): void {
    const userId = client.getUserId();
    if (!userId) return;
    let eventIds: string[];
    try {
        const prefix = prefixOf(userId);
        eventIds = Object.keys(localStorage)
            .filter((key) => key.startsWith(prefix))
            .map((key) => key.slice(prefix.length));
    } catch {
        return;
    }
    for (const eventId of eventIds) {
        const removal = read(userId, eventId);
        if (!removal) continue;
        const deleteMessage = async () => {
            const event = await client.fetchRoomEvent(removal.roomId, eventId);
            if (!event.unsigned?.redacted_because) await client.redactEvent(removal.roomId, eventId);
        };
        run(
            userId,
            eventId,
            removal,
            () => client.getAccessToken(),
            () => {},
            deleteMessage
        ).catch((error) => console.error(error));
    }
}
