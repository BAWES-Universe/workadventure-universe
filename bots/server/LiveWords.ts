import { randomUUID } from 'crypto';
import type { ServerResponse } from 'http';
import type { LiveWordsMessage } from '@workadventure/messages';
import { batchAppend, batchFlush, createBatchState } from '../ai/StreamBatcher';
import { hideSecrets, StreamHider } from './hideSecretsInChat';

// No stored events, room broadcast, backlog or catch-up. An active reader is a tab in this particular direct chat.
// The identity is always taken from the verified session / the bridge's resolved person, never the request body.
type Reader = (packet: LiveWordsMessage) => boolean;
const address = (person: string, room: string, brick: string) => JSON.stringify([person, room, brick]);
export const LIVE_ID = 'universe.live_reply';
/** On the saved words of a reply the person stopped: the chat marks them "Stopped". */
export const STOPPED_KEY = 'universe.stopped';

/** What one bot server tells the others: that a tab is open here (or no longer), or a piece of a reply for a tab open there. */
export type LiveRelayed = { to: string; open?: boolean; from?: string; packet?: LiveWordsMessage };
/** A tab another server holds is forgotten when it stops saying so (it says so on every heartbeat). */
const ELSEWHERE_MS = 45_000;

export class LiveWords {
    private readonly readers = new Map<string, { reader: Reader; writing?: string }>();
    /** Chats whose tab is open on another bot server: which servers hold one, and when each last said so. */
    private readonly elsewhere = new Map<string, Map<string, number>>();
    private sweeping?: ReturnType<typeof setInterval>;
    /** Which server is speaking: its own, so closing a tab here never forgets one that is open elsewhere. */
    private readonly self = randomUUID();
    private relay?: (message: LiveRelayed) => void;

    /** With several bot servers, a chat's tab may be open on another one than its reply is written on: this is how they tell each other. */
    relayThrough(relay: (message: LiveRelayed) => void): void {
        this.relay = relay;
    }

    /** What another server said. */
    heard({ to, open, from = '', packet }: LiveRelayed): void {
        if (typeof to !== 'string') return;
        if (packet) {
            const subscription = this.readers.get(to);
            if (!subscription) return;
            try {
                this.give(to, subscription, packet);
            } catch {
                // Losing a reader never stops generation or affects the saved message.
            }
        } else if (open) this.remember(to, from);
        else this.forget(to, from);
    }

    private remember(to: string, from: string): void {
        let holders = this.elsewhere.get(to);
        if (!holders) this.elsewhere.set(to, (holders = new Map()));
        holders.set(from, Date.now());
        // A server that dies, or whose goodbye is lost, never says it closed: what it held is let go on a timer
        if (!this.sweeping) {
            this.sweeping = setInterval(() => this.sweep(), ELSEWHERE_MS);
            this.sweeping.unref?.();
        }
    }

    private forget(to: string, from: string): void {
        const holders = this.elsewhere.get(to);
        holders?.delete(from);
        if (holders && holders.size === 0) this.elsewhere.delete(to);
    }

    private sweep(): void {
        for (const [to, holders] of this.elsewhere) {
            for (const [from, at] of holders) if (Date.now() - at >= ELSEWHERE_MS) this.forget(to, from);
        }
        if (this.elsewhere.size > 0) return;
        clearInterval(this.sweeping);
        this.sweeping = undefined;
    }

    private heldElsewhere(key: string): boolean {
        return [...(this.elsewhere.get(key)?.values() ?? [])].some((at) => Date.now() - at < ELSEWHERE_MS);
    }

    private give(key: string, subscription: { reader: Reader; writing?: string }, packet: LiveWordsMessage): boolean {
        if (this.readers.get(key) !== subscription || !subscription.reader(packet)) return false;
        // Only a clear takes a preview down: final or stopped words still come down if the chat then refuses the saved ones
        if (packet.state !== 'clear') subscription.writing = packet.replyId;
        else if (subscription.writing === packet.replyId) delete subscription.writing;
        return true;
    }

    listen(person: string, room: string, brick: string, reader: Reader): () => void {
        const key = address(person, room, brick);
        const previous = this.readers.get(key);
        // A second tab can take over future replies. Clear a displaced preview before detaching it:
        // a later tool reset, failed answer or withheld result may have no matching event to clear it.
        if (previous?.writing) {
            try {
                previous.reader({ replyId: previous.writing, state: 'clear', body: '' });
            } catch {
                // Losing a reader never stops generation or affects the saved message.
            }
        }
        const subscription = { reader };
        this.readers.set(key, subscription);
        this.relay?.({ to: key, open: true, from: this.self });
        return () => {
            if (this.readers.get(key) !== subscription) return;
            this.readers.delete(key);
            this.relay?.({ to: key, open: false, from: this.self });
        };
    }

    /**
     * `replyId` is the reply record's: the same id a Stop names. An empty `writing` goes first, so the chat can offer
     * Stop while the Brick is still thinking or working with tools.
     */
    start(person: string, room: string, brick: string, replyId: string, stillAlone: () => boolean): LiveAnswer | undefined {
        const key = address(person, room, brick);
        const subscription = this.readers.get(key);
        const relay = this.heldElsewhere(key) ? this.relay : undefined;
        if (!person || !room || !brick || (!subscription && !relay) || !stillAlone()) return;
        const send: Reader = subscription
            ? (packet) => this.give(key, subscription, packet)
            : (packet) => {
                  relay!({ to: key, packet });
                  return true;
              };
        const answer = new LiveAnswer(replyId, send, stillAlone);
        answer.begin();
        return answer;
    }

    /** POST with the same session as direct-chat. No token in the URL, no proxy caching and no event replay. */
    connect(person: string, room: string, brick: string, response: ServerResponse, valid: () => Promise<boolean>): void {
        response.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            'X-Accel-Buffering': 'no',
        });
        response.flushHeaders();
        const write = (data: string) => {
            if (response.destroyed || response.writableEnded) return false;
            // The finished message is independent. A slow reader must never queue the whole stream in memory.
            if (response.write(data)) return true;
            response.end();
            return false;
        };
        const remove = this.listen(person, room, brick, (packet) => write('data: ' + JSON.stringify(packet) + '\n\n'));
        // WHATWG's SSE authoring guidance suggests a comment every 15 s to survive idle proxies.
        // https://html.spec.whatwg.org/multipage/server-sent-events.html#authoring-notes
        let checking = false;
        const heartbeat = setInterval(() => {
            if (checking) {
                response.end();
                return;
            }
            checking = true;
            void valid()
                .then((ok) => {
                    if (!ok || !write(': connected\n\n')) response.end();
                    else this.relay?.({ to: address(person, room, brick), open: true, from: this.self });
                })
                .catch(() => response.end())
                .finally(() => {
                    checking = false;
                });
        }, 15_000);
        response.once('close', () => {
            clearInterval(heartbeat);
            remove();
        });
    }
}

export const liveWords = new LiveWords();

// An incomplete suffix of an internal mark waits too. Anything after a complete opening mark waits for the
// canonical end-of-turn parser. The face still gets its emotion data and the room card still gets its marker.
export function visiblePrefix(text: string): string {
    const marker = text.search(/\[(?:EMOTION_UPDATE|ROOM_CARD|END_TOOL_REQUEST)|<\/?(?:think|reasoning|redacted_reasoning)\b/i);
    if (marker >= 0) return text.slice(0, marker).trim();
    const upper = text.toUpperCase();
    let end = text.length;
    for (const mark of ['[EMOTION_UPDATE', '[ROOM_CARD', '[END_TOOL_REQUEST', '<THINK>', '<REASONING>', '<REDACTED_REASONING>']) {
        for (let length = 1; length < mark.length; length++) {
            if (upper.endsWith(mark.slice(0, length))) end = Math.min(end, text.length - length);
        }
    }
    return text.slice(0, end).trim();
}

/** One reply. Its drafts can only be delivered directly, never through the Matrix client. */
export class LiveAnswer {
    private readonly batch = createBatchState();
    private readonly hider = new StreamHider();
    private shown = '';
    private safe = '';
    private connected = true;
    private frozen = false;
    private committed = false;
    private withheld = false;

    constructor(
        private readonly id: string,
        private readonly send: Reader,
        private readonly stillAlone: () => boolean
    ) {}

    private emit(state: string, body = ''): boolean {
        if (!this.connected) return false;
        try {
            this.connected = this.send({ replyId: this.id, state, body });
        } catch {
            this.connected = false;
        }
        return this.connected;
    }

    begin(): void {
        this.emit('writing');
    }

    /** The last words the person was shown: what a stopped reply keeps. */
    get words(): string {
        return this.shown;
    }

    append(piece: string, withhold: (words: string) => boolean): void {
        if (!this.connected || this.committed || this.withheld || this.frozen) return;
        batchAppend(this.batch, piece, (delta) => {
            try {
                if (!this.stillAlone()) return this.discard();
                this.safe += this.hider.push(delta);
                const body = visiblePrefix(this.safe);
                if (!body || body === this.shown) return;
                if (withhold(body)) {
                    this.withheld = true;
                    return;
                }
                if (this.emit('writing', body)) this.shown = body;
            } catch {
                this.discard();
            }
        });
    }

    /** A Stop landed: what was shown stays as it is, and what waited to be shown never is. */
    freeze(): void {
        this.frozen = true;
        this.clear();
    }

    private clear(): void {
        batchFlush(this.batch, () => undefined);
    }

    /** A tool's completed narration already has its own delivery path. The reply goes on, under the same id. */
    reset(): void {
        this.clear();
        if (this.shown) {
            this.emit('clear');
            this.emit('writing');
        }
        this.shown = this.safe = '';
        this.hider.reset();
        this.withheld = false;
    }

    /**
     * Authoritative, post-processed words only. The same id rides on the one normal event, whichever arrives first.
     * `stopped`: the person stopped the reply, so the words are the ones they were shown, and the event is marked.
     */
    commit(text: string, stopped = false): Record<string, string | boolean> {
        this.clear();
        const cut = stopped && !!this.shown;
        if (!text || !this.stillAlone() || (!cut && (stopped || !this.shown || this.withheld))) {
            this.discard();
            return {};
        }
        this.committed = true;
        this.emit(cut ? 'stopped' : 'final', hideSecrets(text));
        return { [LIVE_ID]: this.id, ...(cut ? { [STOPPED_KEY]: true } : {}) };
    }

    discard(): void {
        this.clear();
        // Also takes down a Stop offered before any word was shown
        if (!this.committed) this.emit('clear');
        this.connected = false;
        this.shown = this.safe = '';
    }

    finish(delivered: boolean): void {
        if (delivered && this.committed) return this.clear();
        // Committed and then not taken by the chat: what was shown as the reply comes down again
        this.committed = false;
        this.discard();
    }
}
