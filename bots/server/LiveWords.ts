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

export class LiveWords {
    private readonly readers = new Map<string, { reader: Reader; writing?: string }>();
    private readonly turns = new Map<string, { key: string; stop: () => boolean }>();

    listen(person: string, room: string, brick: string, reader: Reader): () => void {
        const key = address(person, room, brick);
        const previous = this.readers.get(key);
        // A second tab can take over future replies. Clear a displaced preview before detaching it:
        // a later tool reset, failed answer or withheld result may have no matching event to clear it.
        if (previous?.writing) {
            this.turns.delete(previous.writing);
            try {
                previous.reader({ replyId: previous.writing, state: 'clear', body: '' });
            } catch {
                // Losing a reader never stops generation or affects the saved message.
            }
        }
        const subscription = { reader };
        this.readers.set(key, subscription);
        return () => {
            if (this.readers.get(key) === subscription) this.readers.delete(key);
        };
    }

    stop(person: string, room: string, brick: string, id: string): boolean {
        const turn = this.turns.get(id);
        return turn?.key === address(person, room, brick) && turn.stop();
    }

    start(person: string, room: string, brick: string, stillAlone: () => boolean): LiveAnswer | undefined {
        const key = address(person, room, brick);
        const subscription = this.readers.get(key);
        if (!person || !room || !brick || !subscription || !stillAlone()) return;
        const send = (packet: LiveWordsMessage) => {
            if (this.readers.get(key) !== subscription || !subscription.reader(packet)) return false;
            if (packet.state === 'writing') subscription.writing = packet.replyId;
            else if (subscription.writing === packet.replyId) delete subscription.writing;
            return true;
        };
        const answer = new LiveAnswer(send, stillAlone, (id, stop) => {
            if (stop) this.turns.set(id, { key, stop });
            else this.turns.delete(id);
        });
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

/** One generation. Its drafts can only be delivered directly, never through the Matrix client. */
export class LiveAnswer {
    readonly controller = new AbortController();
    private readonly batch = createBatchState();
    private readonly hider = new StreamHider();
    private id: string = randomUUID();
    private shown = '';
    private safe = '';
    private connected = true;
    private committed = false;
    private withheld = false;

    constructor(
        private readonly send: Reader,
        private readonly stillAlone: () => boolean,
        private readonly register: (id: string, stop?: () => boolean) => void
    ) {}

    get stopped(): boolean {
        return this.controller.signal.aborted;
    }

    private emit(state: string, body = ''): boolean {
        if (!this.connected) return false;
        try {
            this.connected = this.send({ replyId: this.id, state, body });
        } catch {
            this.connected = false;
        }
        return this.connected;
    }

    append(piece: string, withhold: (words: string) => boolean): void {
        if (!this.connected || this.stopped || this.committed || this.withheld) return;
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
                if (this.emit('writing', body)) {
                    this.shown = body;
                    this.register(this.id, () => this.stop());
                }
            } catch {
                this.discard();
            }
        });
    }

    private stop(): boolean {
        if (!this.shown || this.stopped || this.committed || !this.stillAlone()) return false;
        this.controller.abort();
        this.clear();
        this.emit('stopped');
        return true;
    }

    private clear(): void {
        batchFlush(this.batch, () => undefined);
        this.register(this.id);
    }

    /** A tool's completed narration already has its own delivery path. Never join two generations. */
    reset(): void {
        this.clear();
        if (this.shown && !this.stopped) this.emit('clear');
        this.shown = this.safe = '';
        this.id = randomUUID();
        this.hider.reset();
        this.withheld = false;
    }

    /** Authoritative, post-processed words only. The same id rides on the one normal event, whichever arrives first. */
    commit(text: string): Record<string, string> {
        this.clear();
        if (!this.shown || this.stopped || !text || !this.stillAlone() || this.withheld) {
            this.discard();
            return {};
        }
        this.committed = true;
        this.emit('final', hideSecrets(text));
        return { [LIVE_ID]: this.id };
    }

    discard(): void {
        this.clear();
        if (this.shown && !this.stopped) this.emit('clear');
        this.connected = false;
        this.shown = this.safe = '';
    }

    finish(delivered: boolean): void {
        if (!delivered || !this.committed) this.discard();
        else this.clear();
    }
}
