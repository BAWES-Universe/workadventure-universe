/**
 * Hold to talk: hold a Brick's button to talk only to it, with your call microphone off. Let go to send; slide away to cancel.
 *
 * What is said while holding is recorded apart from the call: its own microphone stream, which is never given to the bubble,
 * the meeting or a broadcast, and is closed as soon as the finger lifts. Nothing leaves this device while the button is held.
 * Letting go sends one clip to that bot alone; sliding away (or anything that interrupts the hold) throws it away unsent.
 *
 * With the clip goes how long ago its recording began, so a slow upload does not make it look newer than it is (a "yes" said
 * during the bot's question is no answer to it). That is told twice: the moment the button is let go, in a message small
 * enough not to wait on the audio, and again with the audio.
 */
import { HOLD_CANCEL_PX, HOLD_START_MS } from "../VoiceNote/HoldGesture";
import {
    browserRecordingFormat,
    VOICE_NOTE_MAX_SECONDS,
    type RecordingFormat,
    type VoiceNoteDetails,
} from "../VoiceNote/VoiceNote";
import { makeVoiceNoteContext, startVoiceNoteRecording } from "../VoiceNote/VoiceNoteRecorder";

/** The rate the clip is sent at: what speech recognition takes. */
const HELD_RATE = 16000;

/** `listening`: the microphone is recording. `away`: it still is, and letting go now throws it all away. */
export type HoldPhase = "idle" | "starting" | "listening" | "away";

/** Which clip this is, and how long before the sending its recording began. */
export interface HeldClip {
    clipId: string;
    startAgeMs: number;
}

/** To one bot: the small message that goes ahead has no audio. */
export type SendHeld = (audio: Uint8Array, clip: HeldClip) => void;

export interface HeldRecording {
    stop: () => Promise<{ file: File; details: VoiceNoteDetails }>;
    cancel: () => void;
}

export interface HoldToTalkDeps {
    /** Opens the microphone and starts recording it. */
    record: () => Promise<HeldRecording>;
    /** The recorded file as the bytes the bot is sent. */
    encode: (file: File) => Promise<Uint8Array>;
    onPhase: (phase: HoldPhase) => void;
    /** The recording could not start (microphone blocked or missing), or what was said could not be read. */
    onFailed: (error: unknown) => void;
}

/** 16-bit samples as G.711 mu-law, one byte each. */
export function muLawOf(samples: Float32Array): Uint8Array {
    const bytes = new Uint8Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        let value = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
        const sign = value < 0 ? 0x80 : 0;
        value = Math.min(Math.abs(value), 32635) + 0x84;
        let exponent = 7;
        for (let mask = 0x4000; exponent > 0 && (value & mask) === 0; mask >>= 1) exponent--;
        bytes[i] = ~(sign | (exponent << 4) | ((value >> (exponent + 3)) & 0x0f)) & 0xff;
    }
    return bytes;
}

/** Reads a recorded file at 16 kHz, mixed to mono, as mu-law. */
export async function encodeHeld(file: File): Promise<Uint8Array> {
    // A context at the rate we send: decoding into it resamples
    const context = new OfflineAudioContext(1, 1, HELD_RATE);
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(audio.length);
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const data = audio.getChannelData(channel);
        for (let i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
    }
    return muLawOf(mono);
}

/** The browser's recorder, on a microphone stream of its own. */
export function recordHeld(format: RecordingFormat): () => Promise<HeldRecording> {
    return () => {
        // Made in the press itself: an iPhone only lets sound run from a touch
        return startVoiceNoteRecording(format, makeVoiceNoteContext());
    };
}

/** Whether this browser can record at all. */
export const canHoldToTalk = (): boolean => browserRecordingFormat() !== undefined;

export class HoldToTalk {
    private phase: HoldPhase = "idle";
    /** Each press has its own number: whatever an earlier one is still waiting for is thrown away. */
    private press = 0;
    private send: SendHeld | undefined;
    private recording: HeldRecording | undefined;
    /** When the recording of this press began (performance.now, which a changed clock does not move). */
    private recordingSince = 0;
    private startTimer: ReturnType<typeof setTimeout> | undefined;
    private maxTimer: ReturnType<typeof setTimeout> | undefined;
    private from = { x: 0, y: 0 };
    private away = false;
    /** The press now down became a hold, however it then ended: it is not also a tap. */
    private heldLongEnough = false;

    constructor(private readonly deps: HoldToTalkDeps) {}

    /** A finger or the mouse button went down. `send` is kept from now: the clip goes to the bot that was pressed, or nowhere. */
    down(x: number, y: number, send: SendHeld): void {
        this.cancel();
        const press = ++this.press;
        this.send = send;
        this.from = { x, y };
        this.away = false;
        this.heldLongEnough = false;
        this.startTimer = setTimeout(() => {
            this.startTimer = undefined;
            this.start(press).catch((error) => console.warn("Hold to talk could not start", error));
        }, HOLD_START_MS);
    }

    move(x: number, y: number): void {
        if (!this.send) return;
        this.away = Math.hypot(x - this.from.x, y - this.from.y) >= HOLD_CANCEL_PX;
        if (this.phase === "listening" || this.phase === "away") this.setPhase(this.away ? "away" : "listening");
    }

    /**
     * The finger lifted. Says whether this press was a hold (so it is not also a tap): false for a quick tap, which does
     * what a tap on the button does.
     */
    up(): boolean {
        clearTimeout(this.startTimer);
        this.startTimer = undefined;
        if (this.phase === "idle") {
            this.send = undefined;
            return this.heldLongEnough;
        }
        const send = this.send;
        const recording = this.recording;
        // Let go before the microphone was recording, or slid away: nothing was said to send
        if (!send || !recording || this.away) {
            this.cancel();
            return true;
        }
        this.recording = undefined;
        this.reset();
        this.finish(recording, send).catch((error) => this.deps.onFailed(error));
        return true;
    }

    /** Throws the press and everything recorded in it away. Nothing is sent. */
    cancel(): void {
        this.press++;
        this.recording?.cancel();
        this.recording = undefined;
        this.reset();
    }

    private reset(): void {
        clearTimeout(this.startTimer);
        clearTimeout(this.maxTimer);
        this.startTimer = undefined;
        this.maxTimer = undefined;
        this.send = undefined;
        this.setPhase("idle");
    }

    private setPhase(phase: HoldPhase): void {
        if (phase === this.phase) return;
        this.phase = phase;
        this.deps.onPhase(phase);
    }

    private async start(press: number): Promise<void> {
        this.heldLongEnough = true;
        this.setPhase("starting");
        let recording: HeldRecording;
        try {
            recording = await this.deps.record();
        } catch (error) {
            if (press !== this.press) return;
            this.reset();
            this.deps.onFailed(error);
            return;
        }
        // The press ended while the microphone was opening
        if (press !== this.press) {
            recording.cancel();
            return;
        }
        this.recording = recording;
        this.recordingSince = performance.now();
        this.setPhase(this.away ? "away" : "listening");
        // A clip is as long as a voice note at most: it goes then, as if they had let go
        this.maxTimer = setTimeout(() => this.up(), VOICE_NOTE_MAX_SECONDS * 1000);
    }

    private async finish(recording: HeldRecording, send: SendHeld): Promise<void> {
        const since = this.recordingSince;
        const clipId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        // At least 1: 0 reads as not told
        const clip = () => ({ clipId, startAgeMs: Math.max(1, Math.ceil(performance.now() - since)) });
        send(new Uint8Array(), clip());
        const { file } = await recording.stop();
        const audio = await this.deps.encode(file);
        if (audio.length > 0) send(audio, clip());
    }
}
