// Plays committed bot segments, one at a time, in real time, to every lane that plays audio. The audio comes from the
// bubble's speech connector as a stream: the first frame plays as soon as the first chunk arrives, not when the whole
// reply is made. Each 20 ms frame is sent when it is due, so a stop is immediate and the provider call is closed with it.
import type { Encoder } from '@evan/opus';
import { Up2 } from './dsp.ts';
import { FRAME_MS, TTS_FRAME_SAMPLES } from './audioFormat.ts';
import { newOpusEncoder } from './opus.ts';
import type { Counters } from './counters.ts';
import type { PlaybackProgress, PlaybackReason } from './protocol.ts';
import { type ProviderReporter, type Voice } from './connectors.ts';
import { ReplyStream } from './replyStream.ts';
import type { OutputFrame, OutputTarget } from './transport.ts';

/** Segments waiting behind the current one. More than this are refused. */
export const MAX_QUEUED_SEGMENTS = 16;
/** The frames last sent that are kept, to go back to the start of a phrase: 3 s of them. */
const KEPT_FRAMES = 3000 / FRAME_MS;
/** This many quiet frames in a row (120 ms) are a short gap between phrases, ... */
const GAP_FRAMES = 6;
/** ... quiet being this RMS of 16-bit samples, or less. */
const GAP_RMS = 200;

const isQuiet = (pcm: Int16Array): boolean => pcm.reduce((sum, v) => sum + v * v, 0) <= GAP_RMS * GAP_RMS * pcm.length;

/** Where the phrase being played began: just after the last short gap in these frames. Their end when there is none. */
function phraseStart(frames: readonly Int16Array[]): number {
    let run = 0;
    let after = frames.length;
    for (let i = frames.length - 1; i >= 0; i--) {
        if (isQuiet(frames[i])) {
            if (run++ === 0) after = i + 1;
            if (run >= GAP_FRAMES) return after;
        } else {
            run = 0;
        }
    }
    return frames.length;
}

interface Segment {
    id: string;
    text: string;
    lang?: string;
    /** Audio the provider has made so far; the whole reply once it is done. */
    totalMs: number;
    playedMs: number;
    /** The longest this reply may play. */
    maxMs: number;
    /** False once any frame had nobody to hear it. */
    deliveredAll: boolean;
    /**
     * The one person this reply is for (game #1993). Its audio goes out only on a path that reaches them and nobody else,
     * frame by frame: someone who connects while it plays is sent none of it.
     */
    onlyFor?: string;
}

export interface SpeakerHost {
    counters: Counters;
    /** This bubble's speech connector. */
    voice: Voice;
    /** Told once per reply how the provider did. Absent for the built-in test engine. */
    provider?: ProviderReporter;
    /** The longest any reply may play, whatever the bot server asks. */
    maxReplyMs: number;
    /** The longest wait for the next piece of audio before the provider counts as failed. */
    speechTimeoutMs: number;
    targets(): OutputTarget[];
    /** False once voice is stopped for the session. */
    active(): boolean;
    progress(message: Omit<PlaybackProgress, 'type' | 'sessionId' | 'ts'>): void;
    /**
     * The first frame of a reply is on its way to someone (#1865): how long the voice took to make its first audio after the reply
     * was handed to it, how long this worker then took to send it, and when that was (`performance.now()`). Times only.
     */
    firstFrame?(timing: { segmentId: string; speakMs: number; playMs: number; sentAt: number }): void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class Speaker {
    private readonly queue: Segment[] = [];
    private current?: Segment;
    private cancel?: PlaybackReason;
    private wake?: () => void;
    private abort?: AbortController;
    private stream?: ReplyStream;
    private stopped = false;
    /** Held: no new frame of the reply is sent until it is let go; already sent audio plays out. */
    private holding = false;
    private release?: () => void;
    /** Played at this fraction of its volume while lowered (a comparison only, never the default). */
    private gain = 1;
    /** The frames of this reply sent last, and those to be sent again before any new one. */
    private recent: Int16Array[] = [];
    private again: Int16Array[] = [];
    private readonly encoder: Encoder = newOpusEncoder(32000);
    private readonly done: Promise<void>;

    constructor(private readonly host: SpeakerHost) {
        this.done = this.run();
    }

    get speaking(): boolean {
        return this.current !== undefined;
    }

    /** The reply playing now, if any (held or not). A reply already being stopped is not playing. */
    get playingId(): string | undefined {
        return this.cancel ? undefined : this.current?.id;
    }

    get held(): boolean {
        return this.holding;
    }

    /**
     * Someone may be speaking over the bot: the reply stops at the next frame not yet sent, and everything after it is
     * kept, exactly, until `resume` (it goes on from that frame) or a stop (it is dropped as today). Already sent audio
     * plays out. Returns the reply held, or undefined when nothing is playing. Holding twice is holding once.
     */
    hold(): string | undefined {
        if (!this.current || this.stopped) return undefined;
        if (!this.holding) {
            this.holding = true;
            this.host.counters.inc('playback_holds');
        }
        return this.current.id;
    }

    /**
     * Goes on from the frame where `hold` stopped it, if that reply is still the one playing. `fromPhrase`: from just
     * after the last short gap in what was sent, at most 3 s back; with no gap there, from that same frame.
     */
    resume(segmentId: string, fromPhrase = false): boolean {
        if (!this.holding || this.current?.id !== segmentId) return false;
        if (fromPhrase) this.again = [...this.recent.splice(phraseStart(this.recent)), ...this.again];
        this.holding = false;
        this.host.counters.inc('playback_resumes');
        this.letGo();
        return true;
    }

    /** Lowers the volume of the reply playing now, or puts it back (1). */
    setGain(gain: number): void {
        this.gain = Math.min(1, Math.max(0, gain));
    }

    private letGo(): void {
        const release = this.release;
        this.release = undefined;
        release?.();
    }

    enqueue(id: string, text: string, maxMs?: number, lang?: string, onlyFor?: string): void {
        if (!this.host.active() || this.queue.length >= MAX_QUEUED_SEGMENTS) {
            this.host.counters.inc('say_rejected');
            this.host.progress({ segmentId: id, playedMs: 0, totalMs: 0, finished: true, interrupted: false, reason: 'rejected' });
            return;
        }
        this.queue.push({ id, text, lang, totalMs: 0, playedMs: 0, maxMs: Math.min(maxMs ?? this.host.maxReplyMs, this.host.maxReplyMs), deliveredAll: true, ...(onlyFor !== undefined ? { onlyFor } : {}) });
        this.wake?.();
    }

    retract(id: string): void {
        const index = this.queue.findIndex((s) => s.id === id);
        if (index >= 0) {
            this.queue.splice(index, 1);
            this.host.progress({ segmentId: id, playedMs: 0, totalMs: 0, finished: true, interrupted: true, reason: 'retract' });
        } else if (this.current?.id === id) {
            this.halt('retract');
            for (const target of this.host.targets()) target.clear?.();
        }
    }

    /**
     * A person spoke over the bot: what is playing stops within a frame, what is queued is dropped, and nothing resumes.
     * Local, with no round trip to the bot server. False when the bot was not saying anything.
     */
    bargeIn(): boolean {
        if (!this.current && !this.queue.length) return false;
        this.host.counters.inc('barge_ins');
        this.stopAll('barge_in');
        return true;
    }

    /** A reply is likely soon: the voice gets ready for it, while voice is on. */
    prepare(): void {
        if (this.stopped || !this.host.active()) return;
        this.host.voice.prepare?.();
    }

    /** Stops what is playing and drops what is queued. */
    stopAll(reason: PlaybackReason): void {
        if (this.current) this.halt(reason);
        for (const target of this.host.targets()) target.clear?.();
        for (const segment of this.queue.splice(0)) {
            this.host.progress({ segmentId: segment.id, playedMs: 0, totalMs: 0, finished: true, interrupted: true, reason });
        }
    }

    async shutdown(): Promise<void> {
        this.stopped = true;
        this.halt('voice_stop');
        this.wake?.();
        await this.done;
        this.host.voice.release?.();
    }

    /** Cancels the reply being played: its audio stops within a frame and the provider call is closed. */
    private halt(reason: PlaybackReason): void {
        this.cancel = reason;
        this.abort?.abort();
        this.stream?.nudge();
        // A held reply that is stopped is never let go again
        this.holding = false;
        this.letGo();
    }

    private async run(): Promise<void> {
        while (!this.stopped) {
            if (!this.queue.length) await new Promise<void>((resolve) => (this.wake = resolve));
            this.wake = undefined;
            const segment = this.queue.shift();
            if (!segment || this.stopped) continue;
            this.current = segment;
            this.cancel = undefined;
            await this.play(segment);
            this.current = undefined;
            this.holding = false;
            this.gain = 1;
            this.recent = [];
            this.again = [];
        }
    }

    /**
     * A reply for one person alone cannot go out: a path it would be sent on reaches other people too. It is then not
     * said at all, rather than said to everyone.
     */
    private shared(onlyFor: string): boolean {
        return this.host.targets().some((target) => target.reach(onlyFor) === 'shared');
    }

    private async play(segment: Segment): Promise<void> {
        const { counters, provider } = this.host;
        const { onlyFor } = segment;
        // Not asked of the provider either: nothing of it is made
        if (onlyFor !== undefined && this.shared(onlyFor)) {
            counters.inc('private_unsaid');
            this.host.progress({ segmentId: segment.id, playedMs: 0, totalMs: 0, finished: true, interrupted: true, reason: 'private' });
            return;
        }
        const abort = (this.abort = new AbortController());
        const requestedAt = performance.now();
        // The provider is read ahead of playback, but never further than this reply may play
        const stream = (this.stream = new ReplyStream(() => this.host.voice.speak({ text: segment.text, lang: segment.lang, signal: abort.signal }), {
            signal: abort.signal,
            capSamples: Math.ceil(segment.maxMs / FRAME_MS) * TTS_FRAME_SAMPLES,
            timeoutMs: this.host.speechTimeoutMs,
        }));
        const up = new Up2();
        let started = false;
        let startedAt = 0;
        let firstAudioAt = 0;
        let timed = false;
        let frame = 0;
        /** Frames sent a second time: they are not more of the reply. */
        let repeated = 0;
        let lastProgress = 0;
        let reason: PlaybackReason = 'completed';
        while (true) {
            if (this.cancel || !this.host.active()) {
                reason = this.cancel ?? 'voice_stop';
                break;
            }
            if ((frame - repeated) * FRAME_MS >= segment.maxMs) {
                reason = 'limit';
                break;
            }
            // A reply with nothing left to send is never kept by a hold: it ends as it would have
            if (this.holding && (!stream.usedUp || this.again.length)) {
                // Held: time stands still for the reply, as while waiting for the provider, so nothing comes out in a burst after.
                // Let go by a resume or a stop; also woken if the reply runs out of audio meanwhile, to end it as above.
                const heldFrom = performance.now();
                const letGo = new Promise<void>((resolve) => (this.release = resolve));
                await (stream.ended ? letGo : Promise.race([letGo, stream.changed()]));
                const heldMs = performance.now() - heldFrom;
                counters.inc('playback_held_ms', Math.round(heldMs));
                if (started) startedAt += heldMs;
                continue;
            }
            const replayed = this.again.shift();
            const pcm24k = replayed ?? stream.take();
            if (!pcm24k) {
                if (stream.ended) break;
                // The provider has not sent the next frame yet: time stands still for the reply until it does
                const waitedFrom = performance.now();
                await stream.changed();
                if (started) startedAt += performance.now() - waitedFrom;
                continue;
            }
            if (!started) {
                started = true;
                startedAt = lastProgress = firstAudioAt = performance.now();
                counters.inc('segments_started');
            }
            // Someone else can hear the path now (they joined its room): the reply stops here, and the rest is only in the chat
            if (onlyFor !== undefined && this.shared(onlyFor)) {
                reason = 'private';
                break;
            }
            const listeners = this.host.targets().filter((t) => t.plays(onlyFor) && (onlyFor === undefined || t.reach(onlyFor) === 'alone'));
            if (listeners.length) {
                let opus: Buffer | undefined;
                const gain = this.gain;
                const pcm = gain >= 1 ? pcm24k : Int16Array.from(pcm24k, (v) => Math.round(v * gain));
                const out: OutputFrame = { pcm24k: pcm, opus: () => (opus ??= Buffer.from(this.encoder.encode(up.process(pcm)))) };
                for (const listener of listeners) listener.sendFrame(out, onlyFor);
                if (!replayed) segment.playedMs += FRAME_MS;
                if (!timed) {
                    timed = true;
                    const sentAt = performance.now();
                    this.host.firstFrame?.({ segmentId: segment.id, speakMs: firstAudioAt - requestedAt, playMs: sentAt - firstAudioAt, sentAt });
                }
            } else {
                segment.deliveredAll = false;
            }
            this.recent.push(pcm24k);
            if (this.recent.length > KEPT_FRAMES) this.recent.shift();
            if (replayed) repeated++;
            frame++;
            if (performance.now() - lastProgress > 500) {
                lastProgress = performance.now();
                this.host.progress({ segmentId: segment.id, playedMs: segment.playedMs, ...(stream.ended ? { totalMs: stream.receivedMs } : {}), finished: false, interrupted: false });
            }
            const wait = startedAt + frame * FRAME_MS - performance.now();
            if (wait > 0) await sleep(wait);
        }
        segment.totalMs = stream.receivedMs;
        // What was handed over and not yet sent out is dropped too
        if (reason === 'private') {
            counters.inc('private_stopped');
            for (const target of this.host.targets()) target.clear?.();
        }
        // The provider's own failure, once it has no more audio to give: a reply that never made any is a failure too
        const failed = stream.failure !== undefined || (reason === 'completed' && stream.received === 0);
        if (failed && reason === 'completed') reason = 'provider';
        // One report per reply: it failed, or it worked (it made audio, even if the reply was cut off), or it was cancelled before any
        if (failed) {
            counters.inc('tts_failed');
            provider?.failed(stream.failure?.status);
        } else if (stream.received > 0 || reason === 'completed') {
            provider?.ok();
        }
        abort.abort();
        this.abort = this.stream = undefined;
        const interrupted = reason !== 'completed';
        counters.inc('tts_generated_ms', segment.totalMs);
        if (interrupted) {
            if (started) counters.inc('segments_cancelled');
            counters.inc('tts_cancelled_ms', Math.max(0, segment.totalMs - segment.playedMs));
        } else {
            counters.inc('segments_completed');
            if (!segment.deliveredAll) reason = 'lane_loss';
        }
        counters.inc('tts_played_ms', segment.playedMs);
        this.host.progress({ segmentId: segment.id, playedMs: segment.playedMs, totalMs: segment.totalMs, finished: true, interrupted, reason });
    }
}
