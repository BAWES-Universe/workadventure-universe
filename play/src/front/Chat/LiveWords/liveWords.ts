import { readable } from "svelte/store";
import type { Readable } from "svelte/store";
import type { LiveWordsMessage } from "@workadventure/messages";

// The preview belongs to a mounted timeline only. Never insert it into the chat's message or unread stores.
export type Draft = { replyId: string; body: string; started: Date; state: "writing" | "final" | "stopped" };
export type LiveState = { draft?: Draft; stop?: () => void; interrupted?: boolean; stopFailed?: boolean };
type Saved = { isMyMessage: boolean; liveReplyId?: string };
type Request = (signal: AbortSignal) => Promise<Response>;
/** The chat's own Stop event, naming the reply (#2346): the same one whatever offers it. */
type SendStop = (replyId: string) => Promise<unknown>;

export const liveLabels = (locale: string) =>
    locale.startsWith("ar")
        ? {
              stop: "إيقاف",
              interrupted: "انقطع العرض المباشر. سيصلك الرد عند اكتماله.",
              stopFailed: "تعذّر الإيقاف. حاول مرة أخرى.",
          }
        : {
              stop: "Stop",
              interrupted: "Live text disconnected. The finished reply will still arrive.",
              stopFailed: "Couldn’t stop. Try again.",
          };

// As in the rest of chat, MessageText runs remend, Marked and the Brick HTML sanitizer. Hide provisional
// destinations and the last lone delimiter before that pass. Never modify a saved event.
export function previewText(words: string): string {
    const fenced = words.match(/^\s*```/gm)?.length ?? 0;
    if (fenced % 2) return words;
    const link = words.replace(/!?\[([^\]\n]*)\]\([^\n)]*$/, "$1").replace(/!?\[([^\]\n]*)$/, "$1");
    const lines = link.split("\n");
    const last = lines.length - 1;
    if (/^\s*\|/.test(lines[last]) && !lines.some((line) => /^\s*\|?\s*:?-+[-: |]*\|[-: |]*$/.test(line))) {
        lines[last] = lines[last]
            .split("|")
            .map((cell) => cell.trim())
            .filter(Boolean)
            .join("  ");
    }
    if (/^\s*(?:\d+[.)]|[-+*]|``?|#{1,6})\s*$/.test(lines[last])) lines.pop();
    return lines
        .join("\n")
        .replace(/(?:^|\s)(?:\*\*?|__?|~~?|``?)$/, "")
        .trimEnd();
}

/** A server sends single-line JSON data events and comment heartbeats, never a replay id. */
export async function readLive(response: Response, accept: (message: LiveWordsMessage) => void): Promise<void> {
    if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
        throw new Error("No live stream");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let tail = "";
    try {
        for (;;) {
            // The stream is read one chunk after another
            // eslint-disable-next-line no-await-in-loop
            const { done, value } = await reader.read();
            if (done) return;
            const lines = (tail + decoder.decode(value, { stream: true })).split("\n");
            tail = lines.pop() ?? "";
            for (const line of lines) {
                if (!line.startsWith("data: ")) continue;
                const packet = JSON.parse(line.slice(6)) as LiveWordsMessage;
                if (typeof packet?.replyId !== "string" || !packet.replyId || typeof packet.body !== "string") continue;
                accept(packet);
            }
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

// A stopped prefix cannot pass the full save/retry checks without potentially another model call.
// Keep it only for the lifetime of that account's room object. Neither reloads nor a new login inherit it.
const stoppedHere = new WeakMap<Readable<readonly Saved[]>, Draft>();

function retainStopped(messages: Readable<readonly Saved[]>, draft: Draft | undefined): void {
    if (draft?.state === "stopped") stoppedHere.set(messages, draft);
    else stoppedHere.delete(messages);
}

export function observeLiveWords(
    messages: Readable<readonly Saved[]>,
    request: Request,
    sendStop: SendStop
): Readable<LiveState> {
    return readable<LiveState>({}, (publish) => {
        const lifetime = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const saved = new Set<string>();
        let draft = stoppedHere.get(messages);
        let pending: string | undefined;
        let interrupted = false;
        let stopFailed = false;
        const render = () => {
            if (lifetime.signal.aborted) return;
            retainStopped(messages, draft);
            publish({
                draft,
                interrupted,
                stopFailed,
                stop: draft?.state === "writing" && !pending ? stop : undefined,
            });
        };
        const unsubscribe = messages.subscribe((list) => {
            // Kept once seen: a saved reply that is deleted no longer says which it was, and a late piece of it must not show again
            for (const message of list) {
                if (!message.isMyMessage && message.liveReplyId) saved.add(message.liveReplyId);
            }
            if (draft && saved.has(draft.replyId)) {
                pending = draft = undefined;
                interrupted = stopFailed = false;
                render();
            } else if (interrupted && list.length && !list[list.length - 1].isMyMessage) {
                interrupted = false;
                render();
            }
        });

        function stop() {
            if (draft?.state !== "writing" || pending) return;
            const id = (pending = draft.replyId);
            stopFailed = false;
            render();
            // Freeze immediately at the visible prefix. A rejected tap must not hide a late, already saved answer.
            sendStop(id)
                .then(() => {
                    if (draft?.replyId !== id || pending !== id) return;
                    pending = undefined;
                    // Nothing was written yet: there are no words to keep on screen
                    draft = draft.body ? { ...draft, state: "stopped" } : undefined;
                    render();
                })
                .catch(() => {
                    if (draft?.replyId !== id || pending !== id) return;
                    pending = undefined;
                    stopFailed = true;
                    render();
                });
        }

        function accept(packet: LiveWordsMessage) {
            const { replyId, body, state } = packet;
            if (lifetime.signal.aborted || saved.has(replyId)) return;
            if (state === "writing" || state === "final") {
                if (
                    state === "writing" &&
                    (pending === replyId || (draft?.replyId === replyId && draft.state !== "writing"))
                )
                    return;
                const visible = state === "writing" ? previewText(body) : body;
                // An empty "writing" says a reply is being made: Stop is offered before its first word
                if (!visible && (state !== "writing" || body)) return;
                if (replyId !== draft?.replyId || state === "final") pending = undefined;
                draft = {
                    replyId,
                    body: visible,
                    state,
                    started: draft?.replyId === replyId ? draft.started : new Date(),
                };
            } else if (draft?.replyId === replyId && state === "stopped") {
                draft = { ...draft, body: body || draft.body, state: "stopped" };
                pending = undefined;
            } else if (draft?.replyId === replyId && state === "clear" && draft.state !== "stopped") {
                pending = draft = undefined;
            } else return;
            interrupted = stopFailed = false;
            render();
        }

        async function connect() {
            try {
                const response = await request(lifetime.signal);
                if (lifetime.signal.aborted) {
                    await response.body?.cancel();
                    return;
                }
                await readLive(response, accept);
            } catch {
                // A stream never decides whether the chat message is delivered.
            }
            if (lifetime.signal.aborted) return;
            if (draft && draft.state !== "stopped") {
                interrupted = true;
                draft = pending = undefined;
                render();
            }
            // EventSource's usual few-second reconnection interval (Chromium kDefaultReconnectDelay).
            // https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/modules/eventsource/event_source.cc
            timer = setTimeout(() => void connect(), 3000);
        }
        if (draft) render();
        void connect();
        return () => {
            lifetime.abort();
            clearTimeout(timer);
            unsubscribe();
            publish({});
        };
    });
}
