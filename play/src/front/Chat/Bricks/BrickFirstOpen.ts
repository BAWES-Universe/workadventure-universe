import { writable, type Readable, type Writable } from "svelte/store";

export type BrickHelloStatus = "saved" | "existing" | "wait" | "unavailable";

type Opening = {
    chatId: string;
    brickId: string;
    done: Promise<void>;
    pending: boolean;
    retryAfter: number;
};

// The pending screen and a direct link can reach the same Matrix room before its first event syncs.
const openings = new WeakMap<object, Opening>();
const MAX_WAIT_MS = 4500;
const RETRY_MS = 300;

/** A failed or slow service must never strand the person's first words. The server owns cross-device deduplication. */
export function startBrickHello(
    room: object,
    chatId: string,
    brickId: string,
    attempt: (signal: AbortSignal) => Promise<BrickHelloStatus>
): Promise<void> {
    const prior = openings.get(room);
    if (
        prior &&
        prior.chatId === chatId &&
        prior.brickId === brickId &&
        (prior.pending || prior.retryAfter > Date.now())
    ) {
        return prior.done;
    }

    const stop = new AbortController();
    let deadline: ReturnType<typeof setTimeout>;
    let retry: ReturnType<typeof setTimeout>;
    const run = new Promise<BrickHelloStatus>((resolve) => {
        deadline = setTimeout(() => {
            stop.abort();
            resolve("unavailable");
        }, MAX_WAIT_MS);
        const ask = async () => {
            try {
                const status = await attempt(stop.signal);
                if (stop.signal.aborted) return;
                if (status === "wait") retry = setTimeout(() => void ask(), RETRY_MS);
                else resolve(status);
            } catch {
                resolve("unavailable");
            }
        };
        void ask();
    });
    const opening: Opening = {
        chatId,
        brickId,
        pending: true,
        retryAfter: Infinity,
        done: run.then((status) => {
            clearTimeout(deadline);
            clearTimeout(retry);
            opening.pending = false;
            if (status === "unavailable") opening.retryAfter = Date.now() + MAX_WAIT_MS;
        }),
    };
    openings.set(room, opening);
    return opening.done;
}

/** Only a room currently opening a Brick has a barrier. Ordinary chats send immediately. */
export function pendingBrickHello(room: object): Promise<void> | undefined {
    const opening = openings.get(room);
    return opening?.pending ? opening.done : undefined;
}

/** What the person said while the Brick's first words were on their way: shown as being sent until it really is. */
export type HeldWords = { id: string; words: string; at: Date };

const held = new WeakMap<object, Writable<HeldWords[]>>();
let holding = 0;
let made = 0;

function heldIn(room: object): Writable<HeldWords[]> {
    let lines = held.get(room);
    if (!lines) {
        lines = writable<HeldWords[]>([]);
        held.set(room, lines);
    }
    return lines;
}

export function heldBrickWords(room: object): Readable<readonly HeldWords[]> {
    return heldIn(room);
}

// The words are only on this page until they go, so closing it asks first
function askBeforeLeaving(event: BeforeUnloadEvent): void {
    event.preventDefault();
    event.returnValue = "";
}

/** The barrier for one send: the words are kept where the chat shows them until the wait ends. Undefined when there is none. */
export function waitForBrickHello(room: object, words: string): Promise<void> | undefined {
    const hello = pendingBrickHello(room);
    if (!hello) return undefined;
    const lines = heldIn(room);
    const line = { id: `brick-held:${++made}`, words, at: new Date() };
    lines.update((all) => [...all, line]);
    if (holding++ === 0) window.addEventListener("beforeunload", askBeforeLeaving);
    return hello.then(() => {
        lines.update((all) => all.filter((other) => other !== line));
        if (--holding === 0) window.removeEventListener("beforeunload", askBeforeLeaving);
    });
}

/** The sender comes from the original Matrix event, never a name or ID inside the message. */
export function brickHelloSender(
    sender: string | null | undefined,
    content: Record<string, unknown>
): string | undefined {
    return sender && content.msgtype === "m.text" && content["universe.brick_hello"] === true ? sender : undefined;
}
