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

/** The sender comes from the original Matrix event, never a name or ID inside the message. */
export function brickHelloSender(
    sender: string | null | undefined,
    content: Record<string, unknown>
): string | undefined {
    return sender && content.msgtype === "m.text" && content["universe.brick_hello"] === true ? sender : undefined;
}
