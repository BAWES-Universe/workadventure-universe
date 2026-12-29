import type { BotStepKind } from "../../../Chat/Bots/BotSteps";
import type { BrickCue } from "../../../Chat/Bots/BrickReaction";
import { ONE_SHOT_SECONDS, type BrickKind } from "./brickMotion";

/**
 * Which moment a Brick's tile is in (Living Bricks), from the signals the game already has. It holds no timers: the tile
 * asks it what to draw at a time and when that can next change, so a settled Brick draws nothing.
 *
 * From the top: work shows while a step runs; then the one-shot for the reply that just ended; then a card waiting for
 * the person's OK; then the steady speaking pose; then rest.
 */
export interface StageInput {
    work?: BotStepKind;
    waiting: boolean;
    talking: boolean;
    /** Changes when someone spoke over the voice. */
    quietSeq: number;
    cue?: BrickCue;
    cueFace?: string;
    /** Changes with every cue. */
    cueSeq: number;
}

export interface StageFrame {
    kind: BrickKind;
    age: number;
    face: string;
    blink: boolean;
}

const BLINK_SECONDS = 0.11;
/** The waiting look settles after this long, and the speaking pose is steady from the start. */
const SETTLE_SECONDS: Partial<Record<BrickKind, number>> = { waiting: 0.16, talk: 0 };
const CONTINUOUS: readonly BrickKind[] = ["search", "read", "write"];

export class BrickStage {
    private input: StageInput;
    private seenCue: number;
    private seenQuiet: number;
    /** Someone spoke over the voice: no speaking pose until the voice has stopped once. */
    private hushed = false;
    private shot: { kind: BrickKind; face: string; at: number } | undefined;
    private kind: BrickKind = "rest";
    private key = "rest";
    private since: number;
    private blinkAt: number;
    private readonly nextBlinkGap: number;

    /**
     * @param first what the tile starts with: a cue or a quiet that is already there is not played again
     * @param blinkAfterMs when the first rare blink happens, different for each tile so Bricks do not blink together
     */
    constructor(first: StageInput, now: number, blinkAfterMs: number) {
        this.input = first;
        this.seenCue = first.cueSeq;
        this.seenQuiet = first.quietSeq;
        this.since = now;
        this.blinkAt = now + blinkAfterMs;
        this.nextBlinkGap = 9400 + (blinkAfterMs % 4000);
    }

    update(input: StageInput, now: number): void {
        if (input.quietSeq !== this.seenQuiet) {
            this.seenQuiet = input.quietSeq;
            this.hushed = true;
        }
        if (!input.talking) this.hushed = false;
        if (input.cueSeq !== this.seenCue) {
            this.seenCue = input.cueSeq;
            if (input.cue) this.shot = { kind: input.cue, face: input.cueFace ?? "", at: now };
        }
        this.input = input;
        this.resolve(now);
    }

    /** Where the stage is at this time. */
    frame(now: number): StageFrame {
        this.resolve(now);
        const playful = this.kind === "upset" || this.kind === "hop" || this.kind === "confetti";
        return {
            kind: this.kind,
            age: (now - this.since) / 1000,
            face: playful ? this.shot?.face ?? "" : "",
            blink: this.kind === "rest" && now >= this.blinkAt && now < this.blinkAt + BLINK_SECONDS * 1000,
        };
    }

    /**
     * How long until the picture can differ, in milliseconds: 0 keeps the clock going (something moves), Infinity needs
     * no frame until the signals change.
     */
    nextChange(now: number): number {
        this.resolve(now);
        if (CONTINUOUS.includes(this.kind) || ONE_SHOT_SECONDS[this.kind] !== undefined) return 0;
        const settle = SETTLE_SECONDS[this.kind];
        if (settle !== undefined) return (now - this.since) / 1000 < settle ? 0 : Infinity;
        // At rest only the rare blink changes the picture: it starts, then it ends
        if (now < this.blinkAt) return this.blinkAt - now;
        return Math.max(1, this.blinkAt + BLINK_SECONDS * 1000 - now);
    }

    private resolve(now: number): void {
        // The next rare blink is planned once this one has passed
        if (now >= this.blinkAt + BLINK_SECONDS * 1000) this.blinkAt = now + this.nextBlinkGap;
        const length = this.shot ? ONE_SHOT_SECONDS[this.shot.kind] : undefined;
        if (this.shot && (length === undefined || now - this.shot.at >= length * 1000)) this.shot = undefined;
        const { work, waiting, talking } = this.input;
        let next: BrickKind = "rest";
        let start: number | undefined;
        if (work) {
            next = work;
        } else if (this.shot) {
            next = this.shot.kind;
            start = this.shot.at;
        } else if (waiting) {
            next = "waiting";
        } else if (talking && !this.hushed) {
            next = "talk";
        }
        // The same one-shot twice is two moments
        const key = start === undefined ? next : `${next}@${start}`;
        if (key !== this.key) {
            this.key = key;
            this.kind = next;
            this.since = start ?? now;
        }
    }
}
