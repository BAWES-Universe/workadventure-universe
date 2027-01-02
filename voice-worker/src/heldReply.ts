// A reply held while a line is judged, for a bot server that judges (it says so in `session.open`, and this worker
// names `playback.verdict` in its features). Speech over the bot then only holds its voice (speaker.ts); the bot server
// says of each line whether it was for the bot:
//   - `stop`: the reply stops, as when someone speaks over a bot nobody judges for
//   - `go_on` (side talk, a line that waits for a yes, the check being down), or a line that was lost or empty, which is
//     never sent: the line is settled. Once every line the reply was held for is settled and everyone has been quiet for
//     QUIET_MS (LONG_QUIET_MS after PAUSES_BEFORE_LONG pauses in one reply), it goes on from the start of its phrase
//   - nothing within MAX_HELD_MS of one pause, a verdict that never comes included: it stops, the rest stays in chat
import type { Counters } from './counters.ts';

/** Quiet from everyone this long before a held reply goes on. */
export const QUIET_MS = 700;
/** The same, once one reply has been paused PAUSES_BEFORE_LONG times. */
export const LONG_QUIET_MS = 1500;
export const PAUSES_BEFORE_LONG = 2;
/** The longest one pause lasts. */
export const MAX_HELD_MS = 20000;
const TICK_MS = 50;

export interface HeldReplyOptions {
    counters: Counters;
    speaker: {
        readonly playingId: string | undefined;
        hold(): string | undefined;
        resume(segmentId: string, fromPhrase: boolean): boolean;
    };
    /** How long since anyone's speech was last heard. */
    quietMs(): number;
    /** Whether a sound is still being judged as speech or not (yieldControl.ts). */
    deciding(): boolean;
    /** Stops the reply, as someone speaking over it does (speaker.bargeIn). */
    stop(): void;
    maxHeldMs?: number;
}

export class HeldReply {
    /** The reply these stretches were heard over. */
    private segmentId?: string;
    /** When the current pause began. Unset: not held by this. */
    private since?: number;
    private pauses = 0;
    /** Every stretch the reply was held for, and who said it: a `stop` for any of them stops it, also one settled before. */
    private readonly lines = new Map<string, string>();
    private readonly unsettled = new Set<string>();
    private tick?: NodeJS.Timeout;

    constructor(private readonly options: HeldReplyOptions) {}

    /** Whether the reply is held here: nothing else lets it go meanwhile. */
    get holding(): boolean {
        this.follow();
        return this.since !== undefined;
    }

    /** A stretch is speech while a reply plays: the reply is held until that line is settled. */
    speech(participantId: string, turnId: string): void {
        if (!this.take()) return;
        this.lines.set(turnId, participantId);
        this.unsettled.add(turnId);
    }

    /** Holds the reply playing now, waiting on no line: it goes on after the quiet. */
    take(): boolean {
        this.follow();
        const playing = this.options.speaker.hold();
        if (playing === undefined) return false;
        this.segmentId = playing;
        if (this.since === undefined) {
            this.since = performance.now();
            this.pauses++;
            this.options.counters.inc('held_pauses');
            this.watch();
        }
        return true;
    }

    /** What the bot server says of a line. One for a reply that is over, or a stretch it was not held for, does nothing. */
    verdict(turnId: string, stop: boolean): void {
        this.follow();
        if (!this.lines.has(turnId)) return;
        if (!stop) return this.settle(turnId);
        this.options.counters.inc('held_stopped');
        this.reset();
        this.options.stop();
    }

    /** A line that will never be judged: lost, or empty. */
    settle(turnId: string): void {
        this.unsettled.delete(turnId);
    }

    /** A person is no longer heard: nothing waits on what they said. */
    gone(participantId: string): void {
        for (const [turnId, who] of this.lines) if (who === participantId) this.settle(turnId);
    }

    close(): void {
        this.reset();
    }

    /** What was kept is about one reply: once another plays, or none, it is all let go. */
    private follow(): void {
        if (this.segmentId !== undefined && this.options.speaker.playingId !== this.segmentId) this.reset();
    }

    private reset(): void {
        clearTimeout(this.tick);
        this.segmentId = this.since = undefined;
        this.pauses = 0;
        this.lines.clear();
        this.unsettled.clear();
    }

    private watch(): void {
        clearTimeout(this.tick);
        this.tick = setTimeout(() => {
            this.follow();
            if (this.since === undefined) return;
            this.look();
            if (this.since !== undefined) this.watch();
        }, TICK_MS);
        this.tick.unref?.();
    }

    private look(): void {
        const { speaker, counters } = this.options;
        const held = performance.now() - this.since!;
        if (held >= (this.options.maxHeldMs ?? MAX_HELD_MS)) {
            counters.inc('held_too_long');
            this.reset();
            this.options.stop();
            return;
        }
        const quiet = this.pauses > PAUSES_BEFORE_LONG ? LONG_QUIET_MS : QUIET_MS;
        if (this.unsettled.size || this.options.deciding() || this.options.quietMs() < quiet) return;
        this.since = undefined;
        counters.inc('held_resumes');
        speaker.resume(this.segmentId!, true);
    }
}
