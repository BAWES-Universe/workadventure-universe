/**
 * Voice notes heard on a speech server the Brick's owner runs (the "openai-compatible" adapter). This server never calls an
 * address a person typed itself: the note goes through the voice worker's /hear, as a held clip does, which guards the call.
 *
 * The worker takes mono 16 kHz mu-law and one upload holds two minutes at most, so the note is decoded here (under the same
 * bounds as when it is measured) and sent in pieces, each cut where it is quietest near its end.
 */
import { HELD_BYTES_PER_MS, hearAtWorker, type HeldAnswer } from './HeldTalk';
import { HearingError, type ClipHearer } from './NoteHearing';
import type { NoteLength } from './NoteLength';
import type { RecognitionConfig } from './protocol';

/** How long a piece is, unless VOICE_NOTE_PIECE_SECONDS says otherwise. */
export const DEFAULT_PIECE_SECONDS = 60;
/** The most one upload from the worker holds: audio past this would be dropped. */
export const MAX_PIECE_SECONDS = 120;
/**
 * How long hearing one note may take in all, unless VOICE_NOTE_OWN_SERVER_SECONDS says otherwise. Orbit holds a note's
 * hearing for two minutes: past that another server may take the note for lost, so this ends a little before.
 */
export const DEFAULT_HEARING_SECONDS = 110;
/** The most it may be set to: inside Orbit's two minutes, with time to tell it the words. */
export const MAX_HEARING_SECONDS = 115;

const PER_SECOND = HELD_BYTES_PER_MS * 1000;
/** Where a cut is looked for: the last so many seconds of a piece, a tenth of a second at a time. */
const CUT_WITHIN_SECONDS = 10;
const FRAME = PER_SECOND / 10;

export function pieceSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const parsed = Number.parseInt(env.VOICE_NOTE_PIECE_SECONDS ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_PIECE_SECONDS) : DEFAULT_PIECE_SECONDS;
}

export function hearingSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const parsed = Number.parseInt(env.VOICE_NOTE_OWN_SERVER_SECONDS ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_HEARING_SECONDS) : DEFAULT_HEARING_SECONDS;
}

/** How loud a mu-law sample is. */
function loudness(byte: number): number {
    const u = ~byte & 0xff;
    return ((((u & 0x0f) << 3) + 0x84) << ((u >> 4) & 0x07)) - 0x84;
}

/** The clip in pieces of at most `most` bytes, cut at the quietest moment near each piece's end so no word is split. */
export function cutAtPauses(audio: Uint8Array, most: number): Uint8Array[] {
    const pieces: Uint8Array[] = [];
    let from = 0;
    while (audio.length - from > most) {
        const end = from + most;
        let cut = end;
        let quietest = Infinity;
        for (let at = end - FRAME; at >= end - Math.min(CUT_WITHIN_SECONDS * PER_SECOND, most / 4); at -= FRAME) {
            let sum = 0;
            for (let i = at; i < at + FRAME; i++) sum += loudness(audio[i]);
            if (sum < quietest) {
                quietest = sum;
                cut = at + FRAME / 2;
            }
        }
        pieces.push(audio.subarray(from, cut));
        from = cut;
    }
    pieces.push(audio.subarray(from));
    return pieces;
}

export interface OwnServerNotesOptions {
    /** The voice worker's /hear and the secret it asks for. */
    hearUrl: string;
    secret?: string;
    length: Pick<NoteLength, 'muLaw'>;
    pieceSeconds?: number;
    /** The longest voice note now (Orbit's Limits, read live); left out, or undefined, `length`'s own. */
    longestSeconds?: () => Promise<number | undefined>;
    /** See DEFAULT_HEARING_SECONDS. */
    hearingSeconds?: number;
    fetcher?: typeof fetch;
}

export class OwnServerNotes implements ClipHearer {
    constructor(private readonly options: OwnServerNotesOptions) {}

    async hear(settings: RecognitionConfig, clip: { bytes: Uint8Array; filename: string }): Promise<{ text: string; seconds: number; uploadMs: number; waitMs: number }> {
        const until = Date.now() + (this.options.hearingSeconds ?? DEFAULT_HEARING_SECONDS) * 1000;
        const audio = await this.options.length.muLaw(clip.bytes, await this.options.longestSeconds?.());
        if (!audio) throw new HearingError('the voice note could not be decoded whole', undefined, { charged: 'no', notTheKey: true });
        // A server that asks for no key has none: the worker takes a key only when there is one
        const { key, ...rest } = settings;
        const recognition: RecognitionConfig = key ? { ...rest, key } : rest;
        const sent = Date.now();
        const words: string[] = [];
        let heard = 0;
        for (const piece of cutAtPauses(audio, (this.options.pieceSeconds ?? DEFAULT_PIECE_SECONDS) * PER_SECOND)) {
            const left = until - Date.now();
            // Out of time with pieces still to hear: not heard, never passed off as the whole note
            if (left <= 0) throw new HearingError('the voice note took too long to hear', undefined, { charged: heard > 0 ? 'yes' : 'no', notTheKey: true });
            const answer = await hearAtWorker(this.options.hearUrl, this.options.secret, { recognition, audio: piece }, this.options.fetcher, left);
            if (!answer.ok) throw failure(answer, heard > 0);
            heard++;
            const text = (answer.text ?? '').trim();
            if (text) words.push(text);
        }
        return { text: words.join(' '), seconds: audio.length / PER_SECOND, uploadMs: 0, waitMs: Date.now() - sent };
    }
}

/** `partly`: an earlier piece of the note was already heard, so the note has cost something whatever happened to this one. */
function failure(answer: HeldAnswer, partly: boolean): HearingError {
    // The speech server's own refusal: the owner's key and server answer for it
    if (answer.provider) return new HearingError('the speech server failed', answer.status, partly ? { charged: 'yes' } : {});
    // Between this server and the voice worker: not the key's fault. A clip the worker never took cost nothing
    const charged = partly ? 'yes' : answer.sent || answer.http === 500 ? 'unknown' : 'no';
    return new HearingError('the voice worker did not hear the clip', undefined, { charged, notTheKey: true });
}
