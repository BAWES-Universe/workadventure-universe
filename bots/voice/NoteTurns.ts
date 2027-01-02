/**
 * Every bot hears voice notes (plan v3): a note is heard through Orbit's hearing answer, apart from the bot's Voice switch, in this
 * order, so nothing is paid twice or for free:
 *
 * 1. Read the clip (the caller already decided the note is for this bot) and measure its real length with ffmpeg, for free.
 * 2. Reserve it at Orbit: the payer is fixed, the person's reply is checked when the bot answers on Universe AI, and the note's
 *    seconds are counted on every limit in one go. A refusal ends it here: nothing reaches a provider.
 * 3. Take the hearing stage's lease (the key is checked again there), then hear the normalized copy with that key. The provider's
 *    ids are kept at Orbit as soon as it takes the note, so a lost hearing is looked up, never sent again.
 * 4. Say what happened: the words (kept, encrypted, for a moment) or why not, and whether the provider may have charged for it.
 *    What the provider still holds goes to Orbit's cleanup jobs, which keep deleting until it confirms.
 *
 * The same note asked again is the same turn: within this server it is the same answer, and across servers Orbit's turn record
 * gives the words already heard. Nothing here throws to the caller: every failure is a `HeardNote` with a reason.
 */
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { decryptApiKey } from '../ai/encryption';
import { BOT_LIMIT_DEFAULTS } from '../ai/types';
import { HearingError, hearingScore, isUnclear, type ClipHearer, type HeardNote, type HearHooks } from './NoteHearing';
import type { NoteLength } from './NoteLength';
import type { CleanupJob, NoteHearingAnswer, Reservation, TurnEvent, VoiceNoteCapabilities, VoiceNoteOrbit } from './VoiceNoteOrbit';
import type { RecognitionConfig } from './protocol';

/** Who sent the note, and what the bot's reply would run on (for the person's reply allowance). */
export interface NoteSender {
    userId: string;
    isGuest?: boolean;
    source?: 'universe-ai' | 'provider' | 'own-key';
    /** How long a note waits for room while only replies being made are in the way: the bot's wait for a typed message. */
    waitSeconds?: number;
    /** Whether the chat the note came from is still the person's and the bot's alone. Nothing is heard once it is not. */
    stillTheirs?: () => boolean;
}

/** A reply limit that stopped the note before it was heard: the caller shows the usual limit card. */
export type TurnHeard = HeardNote | { ok: false; reason: 'reply-limit'; allowance: { limit: string; resetsAt: string; who: string } };

/** Where a guest's note to the Brick for guests stands. */
export type GuestNoteTurn =
    /** Heard: the answer stage is held for the caller, with `generation`. */
    | { kind: 'heard'; turnId: string; generation: number; transcript: string }
    /** Answered before: the kept answer, sent again without running anything. */
    | { kind: 'answered'; turnId: string; transcript: string; answer: string }
    /** Not heard, and nothing is pending: "This note is over N minutes", or "Couldn't listen to this note". */
    | { kind: 'refused'; why: 'too-long' | 'busy' | 'failed' | 'unclear'; longestSeconds?: number }
    /** Its answer is no longer kept: "This answer is no longer available. Send it again." */
    | { kind: 'expired' }
    /** It may have been heard or answered by a server that is gone: never run again on its own. "Couldn't finish this one." */
    | { kind: 'uncertain' };

/** Where a turn spoken on a linked device stands: heard, or why not. */
export type SpokenTurn =
    | Extract<GuestNoteTurn, { kind: 'heard' | 'answered' | 'expired' | 'uncertain' }>
    /** `limit`: the person's replies or note minutes are used up until `resetsAt`; `replyLimit` is there when the chat has a card for it. */
    | { kind: 'refused'; why: 'too-long' | 'busy' | 'failed' | 'no-hearing' | 'limit'; resetsAt?: string; replyLimit?: { limit: string; resetsAt: string; who: string } };

/** What a spoken turn needs of note turns. */
export type SpokenNotes = Pick<NoteTurns, 'spokenNote' | 'answered' | 'answerFailed' | 'delivered'>;

const GUEST_BRICK = 'guest-brick';

/** What the Brick for guests needs of note turns. */
export type GuestNotes = Pick<NoteTurns, 'canHearGuest' | 'guestNote' | 'answered' | 'answerFailed' | 'delivered'>;

export interface NoteTurnsOptions {
    orbit: VoiceNoteOrbit;
    hearers: Record<string, ClipHearer>;
    length: Pick<NoteLength, 'measure'>;
    /** The clip's bytes at its address, or throws. Over `maxBytes` it throws. */
    fetchClip: (url: string, maxBytes: number) => Promise<Uint8Array>;
    /** The longest voice note now (Orbit's Limits), in seconds; undefined when Orbit can't say. */
    longestSeconds: () => Promise<number | undefined>;
    maxBytes: number;
    /** The median confidence under which words are not acted on (NoteWords.ts); none when left out. */
    unclearBelow?: number;
    /** How a person's key did, for its health. */
    report?: (botId: string, providerId: string, outcome: { ok: true } | { ok: false; status?: number; rejected?: boolean }, keyVersion?: string) => void;
    timeoutMs?: number;
    log?: (message: string) => void;
    now?: () => number;
    /** How many notes this server reads and measures at once (each runs ffmpeg); one more is "busy", never queued. One per core by default. */
    measureAtOnce?: number;
    /** Waits, between tries of keeping the words at Orbit. */
    sleep?: (ms: number) => Promise<void>;
}

const CAPABILITIES_MS = 5 * 60_000;
const HEARING_MS = 60_000;
const KEEP_MS = 60 * 60_000;
const KEEP_MAX = 500;
/** How often a note that found only replies being made in its way asks again. */
const REPLY_ASK_AGAIN_MS = 3_000;
/** The waits before keeping the words at Orbit is tried again: what the provider holds is let go only after the last try. */
const KEEP_WORDS_WAITS_MS = [500, 1500];

/** The parts of Orbit this needs. */
export const needsAll = (caps: VoiceNoteCapabilities | null): boolean => !!caps && caps.hearing && caps.reservations && caps.turns;

export class NoteTurns {
    private caps: { at: number; value: VoiceNoteCapabilities | null } | undefined;
    private readonly hearingCache = new Map<string, { at: number; value: NoteHearingAnswer | null }>();
    private readonly done = new Map<string, { at: number; result: Promise<TurnHeard> }>();
    private cleanupTimer: NodeJS.Timeout | undefined;
    private cleaning = false;
    /**
     * Provider objects (a file, a transcription) that Orbit could not keep as a cleanup job and that could not be deleted at once either:
     * kept, by object, until Orbit takes them as a job, which is what confirms they are deleted. Without this the provider keeps a
     * person's audio and transcript until its own expiry (up to 30 days).
     */
    private unconfirmed = new Map<string, { providerId: string; region: string | null; kind: 'file' | 'transcription'; objectId: string; since: number }>();
    private static readonly UNCONFIRMED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
    private static readonly UNCONFIRMED_MAX = 500;
    /** Notes being read and measured now, across bots and guests. */
    private measuring = 0;

    constructor(private readonly options: NoteTurnsOptions) {}

    private get timeoutMs(): number {
        return this.options.timeoutMs ?? 5000;
    }

    private now(): number {
        return (this.options.now ?? Date.now)();
    }

    private log(message: string): void {
        this.options.log?.(`voice note: ${message}`);
    }

    private adapters(): string[] {
        return Object.keys(this.options.hearers);
    }

    /**
     * Which parts of voice notes Orbit has: null for an Orbit from before, which keeps the old way (hear only while the bot talks
     * live). Throws when Orbit can't be asked: that never falls back to anything broader.
     */
    async capabilities(): Promise<VoiceNoteCapabilities | null> {
        if (this.caps && this.now() - this.caps.at < CAPABILITIES_MS) return this.caps.value;
        const value = await this.options.orbit.voiceNoteCapabilities(this.timeoutMs);
        this.caps = { at: this.now(), value };
        return value;
    }

    /** Whether this bot hears voice notes now, for the mic: Orbit's hearing answer, kept for a minute. Never throws. */
    async canHear(botId: string): Promise<boolean> {
        try {
            const kept = this.hearingCache.get(botId);
            const answer = kept && this.now() - kept.at < HEARING_MS ? kept.value : await this.options.orbit.noteHearing(botId, this.adapters(), this.timeoutMs);
            if (!kept || this.now() - kept.at >= HEARING_MS) this.hearingCache.set(botId, { at: this.now(), value: answer });
            return !!answer && answer.route !== 'none' && !!answer.provider && answer.provider.adapter in this.options.hearers;
        } catch (error) {
            this.log(`could not ask Orbit whether bot ${botId} hears (${describe(error)})`);
            return false;
        }
    }

    /**
     * Hears one note for a bot. `turnId` is the chat's own id for the note, the same on every try. `onStart` is called once the note
     * is reserved and this server holds its hearing, just before the provider gets it ("Listening…"); never for a refused note.
     */
    hear(botId: string, turnId: string, clip: { url?: string; bytes?: Uint8Array; expect?: string[] }, sender: NoteSender, onStart?: () => void): Promise<TurnHeard> {
        const key = `${botId}|${turnId}`;
        const now = this.now();
        for (const [id, entry] of this.done) {
            if (now - entry.at > KEEP_MS || this.done.size > KEEP_MAX) this.done.delete(id);
            else break;
        }
        const kept = this.done.get(key);
        if (kept) return kept.result;
        const result = this.run(botId, turnId, clip, sender, onStart).catch((error): TurnHeard => {
            this.log(`could not hear a note (${describe(error)})`);
            return { ok: false, reason: 'failed' };
        });
        this.done.set(key, { at: now, result });
        // A note refused for room or a passing trouble may be asked for again; one that was heard or refused for good is not
        void result.then((heard) => {
            const reason = 'reason' in heard ? heard.reason : undefined;
            if (reason === 'busy' || reason === 'failed' || reason === 'reply-limit' || reason === 'allowance') this.done.delete(key);
        });
        return result;
    }

    /** A place to read and measure one note, or false when this server is measuring as many as it takes at once. */
    private admit(): (() => void) | false {
        const most = this.options.measureAtOnce ?? Math.max(2, availableParallelism());
        if (this.measuring >= most) return false;
        this.measuring++;
        let freed = false;
        return () => {
            if (freed) return;
            freed = true;
            this.measuring--;
        };
    }

    private async run(botId: string, turnId: string, clip: { url?: string; bytes?: Uint8Array; expect?: string[] }, sender: NoteSender, onStart?: () => void): Promise<TurnHeard> {
        const started = this.now();
        // A burst of notes never starts more ffmpeg runs than the server takes: one more is "busy", asked again later
        const free = this.admit();
        if (!free) return { ok: false, reason: 'busy' };
        let bytes: Uint8Array;
        let measured: Awaited<ReturnType<NoteTurnsOptions['length']['measure']>>;
        let downloadMs: number;
        try {
            try {
                bytes = clip.bytes ?? (await this.options.fetchClip(clip.url ?? '', this.options.maxBytes));
            } catch (error) {
                if (/too large/i.test((error as Error)?.message ?? '')) return { ok: false, reason: 'too-big' };
                throw error;
            }
            if (bytes.byteLength > this.options.maxBytes) return { ok: false, reason: 'too-big' };
            downloadMs = this.now() - started;

            // The real length, for free, before anything is paid
            measured = await this.options.length.measure(bytes, await this.options.longestSeconds());
        } finally {
            free();
        }
        if ('reason' in measured) {
            if (measured.reason === 'unavailable') this.log('ffmpeg is not available: notes are not heard');
            return { ok: false, reason: measured.reason === 'too-long' ? 'too-long' : 'failed' };
        }

        const input = {
            scope: 'bot' as const,
            botId,
            userId: sender.userId,
            ...(sender.isGuest !== undefined ? { isGuest: sender.isGuest } : {}),
            clientTurnId: clientTurnIdOf(turnId),
            contentHash: createHash('sha256').update(bytes).digest('hex'),
            seconds: Math.max(1, Math.ceil(measured.seconds)),
            adapters: this.adapters(),
            source: sender.source ?? 'universe-ai',
        };
        let reservation = await this.options.orbit.reserveVoiceNote(input, this.timeoutMs);
        // Only replies still being made are in the way: the note waits a short while for one to end, as a typed message does.
        // No place to read and measure notes is held while it waits
        const giveUpAt = this.now() + (sender.waitSeconds ?? BOT_LIMIT_DEFAULTS.waitSeconds) * 1000;
        while ('reason' in reservation && reservation.reason === 'reply-limit' && reservation.allowance.waiting && this.now() < giveUpAt) {
            // The last question is put as the wait ends
            await new Promise((resolve) => setTimeout(resolve, Math.min(REPLY_ASK_AGAIN_MS, giveUpAt - this.now())));
            // Someone may have joined the chat meanwhile
            if (sender.stillTheirs && !sender.stillTheirs()) return { ok: false, reason: 'failed' };
            reservation = await this.options.orbit.reserveVoiceNote(input, this.timeoutMs);
        }
        const refused = refusal(reservation);
        if (refused) return refused;
        if (!('turn' in reservation)) return { ok: false, reason: 'failed' };
        const turn = reservation.turn;

        // Heard before, on this server or another: the words, never a second hearing
        if (turn.state === 'heard' || turn.state === 'answering' || turn.state === 'answered' || turn.state === 'delivered') {
            const words = reservation.answer?.transcript ?? (await this.wordsOf(turn.id));
            return words !== null ? { ok: true, text: words, provider: 'kept', clipSeconds: measured.seconds, timings: { downloadMs, uploadMs: 0, waitMs: 0, totalMs: this.now() - started } } : { ok: false, reason: 'failed' };
        }
        if (turn.state !== 'reserved' && turn.state !== 'hearing') return { ok: false, reason: 'failed' };
        const { stillTheirs } = sender;
        return this.hearStage(turn.id, measured, { started, downloadMs, botId, onStart, expect: clip.expect, ...(stillTheirs ? { stillOn: async () => stillTheirs() } : {}) });
    }

    /** Takes the hearing stage of a reserved turn and hears its normalized copy; the words are kept at Orbit. */
    private async hearStage(
        turnId: string,
        measured: { seconds: number; bytes: Uint8Array; filename: string },
        context: { started: number; downloadMs: number; botId?: string; onStart?: () => void; stillOn?: () => Promise<boolean>; expect?: string[] }
    ): Promise<HeardNote> {
        const { started, downloadMs, botId, onStart, expect } = context;
        const turn = { id: turnId };
        const lease = await this.options.orbit.leaseVoiceNote(turn.id, { stage: 'hearing', adapters: this.adapters() }, this.timeoutMs);
        if ('reason' in lease) return { ok: false, reason: lease.reason === 'held' ? 'busy' : lease.reason === 'no-hearing' ? 'none' : 'failed' };
        const hearing = lease.hearing;
        const hearer = hearing?.provider ? this.options.hearers[hearing.provider.adapter] : undefined;
        if (!hearing?.provider || !hearing.model || !hearer) {
            await this.record(turn.id, { event: 'hearing-failed', generation: lease.generation, charged: 'no' });
            return { ok: false, reason: 'unsupported' };
        }
        let key: string | null = null;
        try {
            key = decryptApiKey(hearing.provider.apiKeyEncrypted);
        } catch {
            key = null;
        }
        if (!key) {
            this.log(`the key of provider ${hearing.provider.id} could not be read`);
            await this.record(turn.id, { event: 'hearing-failed', generation: lease.generation, charged: 'no' });
            return { ok: false, reason: 'failed' };
        }
        const settings: RecognitionConfig = {
            adapter: hearing.provider.adapter,
            model: hearing.model,
            key,
            ...(hearing.provider.endpoint ? { endpoint: hearing.provider.endpoint } : {}),
            ...(hearing.provider.region ? { region: hearing.provider.region } : {}),
            ...(hearing.language ? { language: hearing.language } : {}),
        };
        const owner = hearing.payer === 'owner';
        const providerId = hearing.provider.id;
        let submitted = !!lease.reconcile;
        // What the provider holds is let go only once the words are kept at Orbit (or the hearing failed), so a paid transcript is
        // never deleted before it is stored. The hearing hands its ids over here instead of deleting them itself
        let left: { file?: string; transcription?: string } | undefined;
        const region = hearing.provider.region;
        const letGo = async (): Promise<void> => {
            if (!left) return;
            const unkept = await this.cleanUp(providerId, region, left);
            left = undefined;
            // What Orbit could not keep as a job is deleted at once, as before cleanup jobs
            const remove = hearer.remove?.bind(hearer);
            const direct: ['file' | 'transcription', string][] = [];
            if (unkept.transcription) direct.push(['transcription', unkept.transcription]);
            if (unkept.file) direct.push(['file', unkept.file]);
            for (const [kind, id] of direct) {
                const status = await (remove ? remove({ key: settings.key ?? '', ...(settings.endpoint ? { endpoint: settings.endpoint } : {}) }, kind, id) : Promise.resolve(0)).catch(() => -1);
                // Deleted, or already gone, is confirmed. Anything else is kept to be tried again
                if (!(status >= 200 && status < 300) && status !== 404) this.keepUnconfirmed(providerId, region, kind, id);
            }
        };
        /** Set when the turn turned out to be over, so that nothing is counted against the provider or the key. */
        let calledOff = false;
        const stillOn = context.stillOn;
        const stillWanted = stillOn
            ? async (): Promise<boolean> => {
                  const on = await stillOn();
                  if (!on) calledOff = true;
                  return on;
              }
            : undefined;
        const hooks: HearHooks = {
            ...(stillWanted ? { stillOn: stillWanted } : {}),
            onSubmitted: async (refs) => {
                submitted = true;
                const ids = Object.fromEntries(Object.entries(refs).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
                await this.record(turn.id, { event: 'submitted', generation: lease.generation, refs: ids });
            },
            cleanup: async (refs) => {
                left = { ...(refs.file ? { file: refs.file } : {}), ...(refs.transcription ? { transcription: refs.transcription } : {}) };
                return {};
            },
        };

        // The last wait before the provider gets the sound. A recording it already holds is only read back, and may be charged
        if (stillWanted && !(await stillWanted())) {
            // Told until Orbit takes it: otherwise the seconds of a note nobody heard stay counted
            const over = await this.tellSurely(turn.id, { event: 'hearing-failed', generation: lease.generation, charged: lease.reconcile ? 'unknown' : 'no' });
            // What the provider still holds of a hearing that was lost is deleted too, but only once Orbit has the turn as over:
            // while it can't be told, or another server holds the turn, the words may still be read back
            if (over && lease.reconcile) {
                const { file, transcription } = lease.reconcile as { file?: unknown; transcription?: unknown };
                left = { ...(typeof file === 'string' ? { file } : {}), ...(typeof transcription === 'string' ? { transcription } : {}) };
                await letGo();
            }
            return { ok: false, reason: 'failed' };
        }
        onStart?.();
        try {
            const heard = lease.reconcile && hearer.reconcile ? await hearer.reconcile(settings, lease.reconcile, hooks) : await hearer.hear(settings, { bytes: measured.bytes, filename: measured.filename, ...(expect?.length ? { expect } : {}) }, hooks);
            const version = hearing.provider.keyVersion ? [hearing.provider.keyVersion] : [];
            if (owner && botId) this.options.report?.(botId, providerId, { ok: true }, ...version);
            this.log(hearingScore(heard, this.options.unclearBelow));
            // Words too unsure to act on are never kept as heard, so no later try reads them back. The provider did the work: it stays counted
            if (isUnclear(heard, this.options.unclearBelow)) {
                await this.record(turn.id, { event: 'hearing-failed', generation: lease.generation, charged: 'yes' });
                await letGo();
                return { ok: false, reason: 'unclear', ...(heard.language ? { language: heard.language } : {}) };
            }
            await this.tellSurely(turn.id, { event: 'heard', generation: lease.generation, transcript: heard.text, seconds: Math.max(0, Math.ceil(heard.seconds ?? measured.seconds)) });
            // Kept, or Orbit still could not be told after the tries above (logged): nothing stays at the provider either way, as
            // the plan says. Without the words at Orbit a guest's turn is not answered, and the guest sends the note again
            await letGo();
            const totalMs = this.now() - started;
            this.log(`heard a ${measured.seconds.toFixed(1)} s note with ${settings.adapter} in ${totalMs} ms (download ${downloadMs}, upload ${heard.uploadMs}, wait ${heard.waitMs})`);
            return { ok: true, text: heard.text, provider: settings.adapter, clipSeconds: measured.seconds, timings: { downloadMs, uploadMs: heard.uploadMs, waitMs: heard.waitMs, totalMs } };
        } catch (error) {
            if (calledOff) {
                await this.tellSurely(turn.id, { event: 'hearing-failed', generation: lease.generation, charged: 'no' });
                await letGo();
                return { ok: false, reason: 'failed' };
            }
            // Only a refusal before the provider took the note is surely free. Anything else may have been charged, so its seconds stay
            // counted, and nothing says it was, so Orbit books nothing ('yes' is for a note the provider returned words for)
            const refused = !submitted && error instanceof HearingError && error.status !== 504 && error.status !== undefined;
            const charged = refused ? 'no' : 'unknown';
            await this.record(turn.id, { event: 'hearing-failed', generation: lease.generation, charged });
            await letGo();
            if (error instanceof HearingError) {
                const version = hearing.provider.keyVersion ? [hearing.provider.keyVersion] : [];
                if (owner && botId) this.options.report?.(botId, providerId, { ok: false, ...(error.status !== undefined ? { status: error.status } : {}), ...(error.rejected ? { rejected: true } : {}) }, ...version);
                if (error.rejected) return { ok: false, reason: 'rejected', status: error.status };
                return { ok: false, reason: 'failed', ...(error.status !== undefined ? { status: error.status } : {}) };
            }
            throw error;
        }
    }

    /** Whether the Brick for guests hears voice notes now, for the mic: every part at Orbit, and Universe AI hearing. Never throws. */
    async canHearGuest(): Promise<boolean> {
        try {
            if (!needsAll(await this.capabilities())) return false;
            const kept = this.hearingCache.get(GUEST_BRICK);
            const answer = kept && this.now() - kept.at < HEARING_MS ? kept.value : await this.options.orbit.guestBrickHearing(this.adapters(), this.timeoutMs);
            if (!kept || this.now() - kept.at >= HEARING_MS) this.hearingCache.set(GUEST_BRICK, { at: this.now(), value: answer });
            return !!answer && answer.route !== 'none' && !!answer.provider && answer.provider.adapter in this.options.hearers;
        } catch (error) {
            this.log(`could not ask Orbit whether the Brick for guests hears (${describe(error)})`);
            return false;
        }
    }

    /**
     * A guest's voice note to the Brick for guests (plan v3): measured, reserved on the guest Brick's own note minutes (per guest and
     * per universe, on Universe AI), heard, and then the answer stage is held for the caller, who runs the model and says
     * `answered` or `answerFailed`. The same turn asked again gives back its kept answer, or its words without a second hearing.
     * `contentHash` covers everything the turn holds (the note, the text, the files, the history), so a reused id is refused.
     */
    async guestNote(input: { guestId: string; roomUrl: string; turnId: string; bytes: Uint8Array; contentHash: string }): Promise<GuestNoteTurn> {
        try {
            if (!needsAll(await this.capabilities())) return { kind: 'refused', why: 'failed' };
            const free = this.admit();
            if (!free) return { kind: 'refused', why: 'busy' };
            let measured: Awaited<ReturnType<NoteTurnsOptions['length']['measure']>>;
            try {
                measured = await this.options.length.measure(input.bytes, await this.options.longestSeconds());
            } finally {
                free();
            }
            if ('reason' in measured) {
                if (measured.reason === 'unavailable') this.log('ffmpeg is not available: notes are not heard');
                return { kind: 'refused', why: measured.reason === 'too-long' ? 'too-long' : 'failed' };
            }
            const reservation = await this.options.orbit.reserveVoiceNote(
                {
                    scope: 'guest-brick',
                    roomUrl: input.roomUrl,
                    userId: input.guestId,
                    isGuest: true,
                    clientTurnId: clientTurnIdOf(input.turnId),
                    contentHash: input.contentHash,
                    seconds: Math.max(1, Math.ceil(measured.seconds)),
                    adapters: this.adapters(),
                },
                this.timeoutMs
            );
            if ('reason' in reservation) {
                if (reservation.reason === 'expired') return { kind: 'expired' };
                if (reservation.reason === 'too-long') return { kind: 'refused', why: 'too-long', longestSeconds: (reservation as Extract<Reservation, { reason: 'too-long' }>).longestSeconds };
                return { kind: 'refused', why: reservation.reason === 'busy' ? 'busy' : 'failed' };
            }
            return await this.holdAnswer(reservation, measured);
        } catch (error) {
            this.log(`could not hear a note for the Brick for guests (${describe(error)})`);
            return { kind: 'refused', why: 'failed' };
        }
    }

    /** A reserved turn whose caller answers it: its kept answer, or its words with the answer stage held for the caller. */
    private async holdAnswer(
        reservation: Extract<Reservation, { ok: true }>,
        measured: { seconds: number; bytes: Uint8Array; filename: string },
        botId?: string,
        stillOn?: () => Promise<boolean>
    ): Promise<Extract<GuestNoteTurn, { kind: 'heard' | 'answered' | 'expired' | 'uncertain' }> | { kind: 'refused'; why: 'busy' | 'failed' | 'unclear' }> {
        const turn = reservation.turn;
        if (reservation.answer?.answer !== undefined) return { kind: 'answered', turnId: turn.id, transcript: reservation.answer.transcript, answer: reservation.answer.answer };
        if (turn.state === 'reserved' || turn.state === 'hearing') {
            const started = this.now();
            const heard = await this.hearStage(turn.id, measured, { started, downloadMs: 0, ...(botId ? { botId } : {}), ...(stillOn ? { stillOn } : {}) });
            if ('reason' in heard) return { kind: 'refused', why: heard.reason === 'busy' || heard.reason === 'unclear' ? heard.reason : 'failed' };
        } else if (turn.state === 'answering') {
            return { kind: 'refused', why: 'busy' };
        } else if (turn.state === 'answered' || turn.state === 'delivered') {
            return { kind: 'expired' };
        } else if (turn.state !== 'heard') {
            return { kind: 'uncertain' };
        }
        const lease = await this.options.orbit.leaseVoiceNote(turn.id, { stage: 'answer' }, this.timeoutMs);
        if (!('generation' in lease)) {
            const reason = (lease as { reason: string }).reason;
            return reason === 'held' ? { kind: 'refused', why: 'busy' } : reason === 'expired' ? { kind: 'expired' } : { kind: 'uncertain' };
        }
        if (typeof lease.transcript !== 'string') return { kind: 'uncertain' };
        return { kind: 'heard', turnId: turn.id, generation: lease.generation, transcript: lease.transcript };
    }

    /**
     * A turn spoken on a linked device (device link contract v2.2, part 8): measured, reserved as a voice note to the bot with the
     * turn id and the device, heard, and then the answer stage is held for the caller, who says `answered` or `answerFailed`. The
     * same turn asked again gives back its kept answer, or its words without a second hearing.
     */
    async spokenNote(input: {
        botId: string;
        userId: string;
        turnId: string;
        deviceId: string;
        bytes: Uint8Array;
        contentHash: string;
        source: NonNullable<NoteSender['source']>;
        /** Asked after each wait, before anything more is held or paid for: false ends the turn. */
        stillOn?: () => Promise<boolean>;
    }): Promise<SpokenTurn> {
        try {
            if (!needsAll(await this.capabilities())) return { kind: 'refused', why: 'no-hearing' };
            const free = this.admit();
            if (!free) return { kind: 'refused', why: 'busy' };
            let measured: Awaited<ReturnType<NoteTurnsOptions['length']['measure']>>;
            try {
                measured = await this.options.length.measure(input.bytes, await this.options.longestSeconds());
            } finally {
                free();
            }
            if ('reason' in measured) {
                if (measured.reason === 'unavailable') this.log('ffmpeg is not available: notes are not heard');
                return { kind: 'refused', why: measured.reason === 'too-long' ? 'too-long' : 'failed' };
            }
            if (input.stillOn && !(await input.stillOn())) return { kind: 'refused', why: 'failed' };
            const reservation = await this.options.orbit.reserveVoiceNote(
                {
                    scope: 'bot',
                    botId: input.botId,
                    userId: input.userId,
                    isGuest: false,
                    clientTurnId: clientTurnIdOf(input.turnId),
                    contentHash: input.contentHash,
                    seconds: Math.max(1, Math.ceil(measured.seconds)),
                    adapters: this.adapters(),
                    source: input.source,
                    deviceId: input.deviceId,
                },
                this.timeoutMs
            );
            if ('reason' in reservation) {
                switch (reservation.reason) {
                    case 'expired':
                        return { kind: 'expired' };
                    case 'reply-limit':
                        return { kind: 'refused', why: 'limit', resetsAt: reservation.allowance.resetsAt, replyLimit: reservation.allowance };
                    case 'note-minutes':
                        return { kind: 'refused', why: 'limit', resetsAt: reservation.resetsAt };
                    case 'too-long':
                    case 'busy':
                    case 'no-hearing':
                        return { kind: 'refused', why: reservation.reason };
                    default:
                        return { kind: 'refused', why: 'failed' };
                }
            }
            const held = await this.holdAnswer(reservation, measured, input.botId, input.stillOn);
            // Words too unsure to act on: the device has no line of its own for that, so the turn failed and is said again
            return held.kind === 'refused' && held.why === 'unclear' ? { kind: 'refused', why: 'failed' } : (held as SpokenTurn);
        } catch (error) {
            this.log(`could not hear a spoken turn (${describe(error)})`);
            return { kind: 'refused', why: 'failed' };
        }
    }

    /**
     * The answer of a guest's note: kept at Orbit, encrypted, until the device says it has it (15 minutes at most). Throws when
     * Orbit did not keep it. The guest reply path then still sends the answer and keeps the try counted (never given back), so
     * a retry of the turn is refused by Orbit's count and the model never runs twice for one note.
     */
    answered(turnId: string, generation: number, answer: string): Promise<void> {
        return this.options.orbit.recordVoiceNote(turnId, { event: 'answered', generation, answer }, this.timeoutMs);
    }

    /** The model failed: the words stay, so the next try answers without hearing the note again. */
    answerFailed(turnId: string, generation: number): Promise<void> {
        return this.record(turnId, { event: 'answer-failed', generation });
    }

    /** The device has the answer: Orbit deletes it. */
    delivered(turnId: string): Promise<void> {
        return this.record(turnId, { event: 'delivered' });
    }

    /** The words a turn already has, read through the answer stage and handed straight back, so nothing is heard again. */
    private async wordsOf(turnId: string): Promise<string | null> {
        const lease = await this.options.orbit.leaseVoiceNote(turnId, { stage: 'answer' }, this.timeoutMs);
        if (!('generation' in lease) || typeof lease.transcript !== 'string') return null;
        await this.record(turnId, { event: 'answer-failed', generation: lease.generation });
        return lease.transcript;
    }

    /**
     * Tells Orbit what must not be lost (the words heard, before what the provider holds is let go; a hearing that was never
     * made): tried again a little later when Orbit can't be reached or fails for a moment, never when it refuses (another
     * server took over). Never throws: a last failure is logged. True once Orbit has taken it.
     */
    private async tellSurely(turnId: string, event: TurnEvent): Promise<boolean> {
        const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        for (let attempt = 0; ; attempt++) {
            try {
                // eslint-disable-next-line no-await-in-loop
                await this.options.orbit.recordVoiceNote(turnId, event, this.timeoutMs);
                return true;
            } catch (error) {
                const status = (error as { response?: { status?: number } } | null)?.response?.status;
                const passing = status === undefined || status >= 500 || status === 429;
                if (!passing || attempt >= KEEP_WORDS_WAITS_MS.length) {
                    this.log(`could not tell Orbit "${event.event}" for a turn (${describe(error)})`);
                    return false;
                }
                // eslint-disable-next-line no-await-in-loop
                await sleep(KEEP_WORDS_WAITS_MS[attempt]);
            }
        }
    }

    /** Says what happened. A refusal (another server took over) or an Orbit that can't be reached is only logged. */
    private async record(turnId: string, event: TurnEvent): Promise<void> {
        try {
            await this.options.orbit.recordVoiceNote(turnId, event, this.timeoutMs);
        } catch (error) {
            this.log(`could not tell Orbit "${event.event}" for a turn (${describe(error)})`);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------------
    // What the provider still holds
    // ---------------------------------------------------------------------------------------------------------------------

    /**
     * Hands the provider's copies to Orbit's cleanup jobs, then tries them at once. Answers the copies Orbit could not keep, so
     * the hearing deletes those itself instead of leaving them unrecorded. Never throws.
     */
    async cleanUp(providerId: string, region: string | null, refs: { file?: string; transcription?: string }): Promise<{ file?: string; transcription?: string }> {
        const jobs: { kind: 'file' | 'transcription'; objectId: string }[] = [];
        if (refs.transcription) jobs.push({ kind: 'transcription', objectId: refs.transcription });
        if (refs.file) jobs.push({ kind: 'file', objectId: refs.file });
        const unkept: { file?: string; transcription?: string } = {};
        for (const job of jobs) {
            try {
                await this.options.orbit.addVoiceNoteCleanup({ providerId, region, ...job }, this.timeoutMs);
            } catch (error) {
                unkept[job.kind] = job.objectId;
                this.log(`could not keep a ${job.kind} to delete, deleting it at once instead (${describe(error)})`);
            }
        }
        void this.cleanNow();
        return unkept;
    }

    private keepUnconfirmed(providerId: string, region: string | null, kind: 'file' | 'transcription', objectId: string): void {
        this.log(`could not delete a ${kind} at the provider, keeping it to try again`);
        this.unconfirmed.set(`${providerId}|${kind}|${objectId}`, { providerId, region, kind, objectId, since: this.now() });
        // Bounded: the oldest are let go first
        while (this.unconfirmed.size > NoteTurns.UNCONFIRMED_MAX) {
            const oldest = this.unconfirmed.keys().next().value;
            if (oldest === undefined) break;
            this.unconfirmed.delete(oldest);
        }
    }

    /** Offers what could not be deleted to Orbit as cleanup jobs again; what it takes is let go. Stops at the first refusal (Orbit is down): the rest wait. */
    private async offerUnconfirmed(): Promise<void> {
        for (const [key, entry] of [...this.unconfirmed]) {
            if (this.now() - entry.since > NoteTurns.UNCONFIRMED_KEEP_MS) {
                this.unconfirmed.delete(key);
                continue;
            }
            try {
                await this.options.orbit.addVoiceNoteCleanup({ providerId: entry.providerId, region: entry.region, kind: entry.kind, objectId: entry.objectId }, this.timeoutMs);
                this.unconfirmed.delete(key);
            } catch {
                return;
            }
        }
    }

    /** Deletes what is due, until the provider confirms each. Runs one round at a time; never throws. */
    async cleanNow(): Promise<number> {
        if (this.cleaning) return 0;
        this.cleaning = true;
        let settled = 0;
        try {
            // An Orbit from before has no cleanup jobs: its notes are deleted at once, as before
            if (!needsAll(await this.capabilities().catch(() => null))) return 0;
            await this.offerUnconfirmed();
            const jobs = await this.options.orbit.claimVoiceNoteCleanups(20, this.timeoutMs);
            for (const job of jobs) {
                await this.cleanOne(job);
                settled++;
            }
        } catch (error) {
            this.log(`could not read the cleanups that are due (${describe(error)})`);
        } finally {
            this.cleaning = false;
        }
        return settled;
    }

    private async cleanOne(job: CleanupJob): Promise<void> {
        const hearer = this.options.hearers[job.provider.adapter];
        let outcome: { status: number } | { failed: true };
        try {
            const key = decryptApiKey(job.provider.apiKeyEncrypted);
            if (!key || !hearer?.remove) throw new Error('no way to delete it here');
            outcome = { status: await hearer.remove({ key, ...(job.provider.endpoint ? { endpoint: job.provider.endpoint } : {}) }, job.kind, job.objectId) };
        } catch {
            outcome = { failed: true };
        }
        try {
            await this.options.orbit.settleVoiceNoteCleanup(job.id, { ...outcome, lease: job.lease }, this.timeoutMs);
        } catch (error) {
            this.log(`could not tell Orbit how a cleanup went (${describe(error)})`);
        }
    }

    /** Keeps deleting what is due, every `everyMs`, for as long as the server runs. */
    startCleaning(everyMs = 60_000): void {
        if (this.cleanupTimer) return;
        this.cleanupTimer = setInterval(() => void this.cleanNow(), everyMs);
        this.cleanupTimer.unref?.();
    }

    stopCleaning(): void {
        if (this.cleanupTimer) clearInterval(this.cleanupTimer);
        this.cleanupTimer = undefined;
    }
}

/** A turn id Orbit takes (255 characters at most): long ones are hashed, so the same note always has the same id. */
export function clientTurnIdOf(turnId: string): string {
    return turnId.length <= 200 ? turnId : `h:${createHash('sha256').update(turnId).digest('hex')}`;
}

/** Orbit's refusal as the chat's reason, or null when the note was reserved. */
function refusal(reservation: Reservation): TurnHeard | null {
    if (!('reason' in reservation)) return null;
    switch (reservation.reason) {
        case 'reply-limit': {
            const { limit, resetsAt, who } = (reservation as Extract<Reservation, { reason: 'reply-limit' }>).allowance;
            return { ok: false, reason: 'reply-limit', allowance: { limit, resetsAt, who } };
        }
        case 'note-minutes':
            return { ok: false, reason: 'allowance' };
        case 'too-long':
            return { ok: false, reason: 'too-long' };
        case 'busy':
            return { ok: false, reason: 'busy' };
        case 'no-hearing':
            return { ok: false, reason: 'none' };
        default:
            return { ok: false, reason: 'failed' };
    }
}

/** A line about a failure that cannot carry a key or words. */
function describe(error: unknown): string {
    if (error instanceof HearingError) return error.status ? `status ${error.status}` : 'provider error';
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status) return `status ${status}`;
    return error instanceof Error ? error.constructor.name : 'error';
}
