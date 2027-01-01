/**
 * Puts hearing for voice notes together out of the bot server's own parts: Orbit for what the bot hears with (the same profile
 * and key its calls use) and for its listening time; the provider's file API for the words. Kept apart from NoteHearing so that
 * file can be tested with plain stand-ins.
 */
import type { AdminApiService } from '../server/AdminApiService';
import { FileParser } from '../services/FileParser';
import { NoteHearing, type Clip, type HearingSettings, type NoteAllowance } from './NoteHearing';
import { NoteLength } from './NoteLength';
import { UNCLEAR_CONFIDENCE } from './NoteWords';
import { NoteTurns, needsAll, type GuestNotes, type NoteSender, type SpokenNotes, type TurnHeard } from './NoteTurns';
import { speechAtWorker, workerHearUrl, workerSpeechUrl } from './HeldTalk';
import type { SpeechEvidence } from './protocol';
import { hearingSeconds, OwnServerNotes, pieceSeconds } from './OwnServerNotes';
import { SonioxNotes } from './SonioxNotes';
import { ListeningBudget } from './VoiceListening';
import { BotVoiceSettings } from './VoiceSettings';
import { voiceOrbitSettings, voiceWorkerSettings } from './settings';

/** The limits on one note. Ordinary settings; Orbit supplies them per bot later. */
export interface NoteLimits {
    /** The longest note heard, in seconds. */
    maxSeconds: number;
    /** The most bytes read for one note. */
    maxBytes: number;
    /** The most words kept of one transcript, in characters. */
    maxChars: number;
    /** The median confidence under which words are not acted on (NoteWords.ts). */
    unclearBelow: number;
}

export const DEFAULT_NOTE_LIMITS: NoteLimits = { maxSeconds: 300, maxBytes: 15 * 1024 * 1024, maxChars: 4000, unclearBelow: UNCLEAR_CONFIDENCE };

export function noteLimits(env: NodeJS.ProcessEnv = process.env): NoteLimits {
    const positive = (value: string | undefined, fallback: number): number => {
        const parsed = Number.parseInt(value ?? '', 10);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };
    // A confidence is from 0 to 1; 0 acts on whatever is heard, as before the setting existed
    const share = (value: string | undefined, fallback: number): number => {
        const parsed = Number.parseFloat(value ?? '');
        return parsed >= 0 && parsed <= 1 ? parsed : fallback;
    };
    return {
        maxSeconds: positive(env.VOICE_NOTE_HEAR_MAX_SECONDS, DEFAULT_NOTE_LIMITS.maxSeconds),
        maxBytes: positive(env.VOICE_NOTE_HEAR_MAX_MB, DEFAULT_NOTE_LIMITS.maxBytes / (1024 * 1024)) * 1024 * 1024,
        maxChars: positive(env.VOICE_NOTE_TRANSCRIPT_MAX_CHARS, DEFAULT_NOTE_LIMITS.maxChars),
        unclearBelow: share(env.VOICE_NOTE_UNCLEAR_CONFIDENCE, DEFAULT_NOTE_LIMITS.unclearBelow),
    };
}

/** What the bot's reply would run on, for the person's reply allowance: Universe AI, a server provider or the maker's own key. */
export type ReplySourceOf = (botId: string) => Promise<'universe-ai' | 'provider' | 'own-key' | null>;

/** What a chat needs of hearing: hear a note for a bot, and know whether the bot can hear at all. */
export interface NoteHearingService {
    /**
     * Hears one note. `sender` is who sent it (needed to count it on their allowances). `onStart` is called just before the note goes
     * to the provider ("Listening…"), never for a note refused before that. A `reply-limit` failure means the person's replies are
     * used up: nothing was heard, and the usual limit card is for the reply path to show.
     */
    hear(botId: string, messageId: string, clip: Clip, sender?: { userId?: string; isGuest?: boolean }, onStart?: () => void): Promise<TurnHeard>;
    /**
     * Whether this bot hears voice notes now. With an Orbit that has voice notes for every bot: whenever Orbit's hearing answer has a
     * provider this server can send a file to, whatever the bot's Voice switch says. With an Orbit from before: only while the bot's
     * voice is on, as before. Never throws.
     */
    canHear(botId: string): Promise<boolean>;
    /** Tells hearing what a bot's reply would run on (the bot server's AI service knows). */
    useReplySource(source: ReplySourceOf): void;
    /** Keeps deleting what the hearing provider still holds, until it confirms. */
    startCleaning(): void;
    readonly limits: NoteLimits;
    /** Voice notes to the Brick for guests: always the turns at Orbit (an Orbit from before has none, so it hears none). */
    readonly guest: GuestNotes;
    /** Turns spoken on a linked device, for a bot: the same turns at Orbit, so none with an Orbit from before. */
    readonly spoken: SpokenNotes;
    /** Whether a voice is in a clip, as the voice worker's detector hears it: no words, no provider, nothing paid. */
    voiceIn(bytes: Uint8Array): Promise<SpeechEvidence>;
}

/** Null where hearing can't work: no Orbit set up for voice. */
export function buildNoteHearing(admin: AdminApiService, env: NodeJS.ProcessEnv = process.env): NoteHearingService | null {
    if (!admin.isConfigured() || !env.BOT_SERVICE_TOKEN) return null;
    const limits = noteLimits(env);
    const worker = voiceWorkerSettings(env);
    const length = new NoteLength({ maxSeconds: limits.maxSeconds, maxBytes: limits.maxBytes });
    const orbit = voiceOrbitSettings(env);
    // The longest voice note now, read live and kept a little while
    let longest: { at: number; value: number | undefined } | undefined;
    const longestSeconds = async (): Promise<number | undefined> => {
        if (longest && Date.now() - longest.at < orbit.limitsCacheMs) return longest.value;
        try {
            const value = (await admin.getVoiceLimits(orbit.timeoutMs))?.longestNoteSeconds;
            longest = { at: Date.now(), value: typeof value === 'number' && value > 0 ? value : undefined };
        } catch {
            longest = { at: Date.now(), value: longest?.value };
        }
        return longest.value;
    };
    const hearers = {
        soniox: new SonioxNotes(),
        // An owner's own speech server, reached through the voice worker
        'openai-compatible': new OwnServerNotes({ hearUrl: workerHearUrl(worker.url), secret: worker.secret, length, longestSeconds, pieceSeconds: pieceSeconds(env), hearingSeconds: hearingSeconds(env) }),
    };
    const perBot = new Map<string, { hearing: NoteHearing; settings: BotVoiceSettings }>();
    const log = (message: string) => console.warn(`[NoteHearing] ${message}`);

    const forBot = (botId: string) => {
        let entry = perBot.get(botId);
        if (entry) return entry;
        const settings = new BotVoiceSettings(botId, admin, orbit, log);
        const budget = new ListeningBudget(botId, admin, () => undefined, log);
        const allowance: NoteAllowance = {
            allowed: async () => {
                await budget.check(true).catch(() => undefined);
                return !budget.isSpent();
            },
            spend: (seconds) => budget.add(seconds * 1000),
        };
        const hearingSettings: HearingSettings = {
            recognition: async () => {
                const active = await settings.active();
                if (!active.speaks) return null;
                const session = await settings.sessionSettings(active);
                if (!session) return null;
                const { providerId, owner, keyVersion } = active.providers.recognition;
                return { recognition: session.recognition, providerId, owner, ...(keyVersion ? { keyVersion } : {}) };
            },
            report: (providerId, part, outcome, keyVersion) => settings.report(providerId, part, outcome, keyVersion),
        };
        const hearing = new NoteHearing({
            fetchClip: async (url, maxBytes) => new Uint8Array(await FileParser.fetchBytes(url, maxBytes)),
            hearers,
            settings: hearingSettings,
            allowance,
            limits,
            unclearBelow: limits.unclearBelow,
            log,
        });
        entry = { hearing, settings };
        perBot.set(botId, entry);
        return entry;
    };

    // Before: hearing only while the bot talks live, on its live voice's provider
    const before = {
        hear: (botId: string, messageId: string, clip: Clip) => forBot(botId).hearing.hear(`${botId}:${messageId}`, clip),
        canHear: async (botId: string) => {
            try {
                const active = await forBot(botId).settings.active();
                if (!active.speaks) return false;
                const session = await forBot(botId).settings.sessionSettings(active);
                return !!session && session.recognition.adapter in hearers;
            } catch {
                return false;
            }
        },
    };

    // Now: every bot hears, apart from talking live, reserved at Orbit before anything is paid (NoteTurns)
    let replySource: ReplySourceOf = async () => null;
    const turns = new NoteTurns({
        orbit: admin,
        hearers,
        length,
        fetchClip: async (url, maxBytes) => new Uint8Array(await FileParser.fetchBytes(url, maxBytes)),
        longestSeconds,
        maxBytes: limits.maxBytes,
        unclearBelow: limits.unclearBelow,
        report: (botId, providerId, outcome, keyVersion) => forBot(botId).settings.report(providerId, 'recognition', outcome, keyVersion),
        timeoutMs: orbit.timeoutMs,
        log,
    });

    /** "now" with an Orbit that has every part, "before" with one from before (no bundle), "none" when Orbit can't be asked. */
    const way = async (): Promise<'now' | 'before' | 'none'> => {
        try {
            const caps = await turns.capabilities();
            if (caps === null) return 'before';
            // An Orbit with only some of the parts is never read as one from before: nothing broader than it says
            return needsAll(caps) ? 'now' : 'none';
        } catch {
            return 'none';
        }
    };

    return {
        limits,
        hear: async (botId, messageId, clip, sender, onStart) => {
            const which = await way();
            if (which === 'before') {
                onStart?.();
                return before.hear(botId, messageId, clip);
            }
            if (which === 'none' || !sender?.userId) return { ok: false, reason: 'failed' };
            let source: NoteSender['source'];
            try {
                source = (await replySource(botId)) ?? undefined;
            } catch {
                source = undefined;
            }
            const who: NoteSender = { userId: sender.userId, ...(sender.isGuest !== undefined ? { isGuest: sender.isGuest } : {}), ...(source ? { source } : {}) };
            return turns.hear(botId, messageId, clip, who, onStart);
        },
        canHear: async (botId) => {
            const which = await way();
            if (which === 'before') return before.canHear(botId);
            return which === 'now' && turns.canHear(botId);
        },
        useReplySource: (source) => {
            replySource = source;
        },
        startCleaning: () => turns.startCleaning(),
        guest: turns,
        spoken: {
            // The caller says what the answer would run on: a device turn never guesses who pays
            spokenNote: (input) => turns.spokenNote(input),
            answered: (turnId, generation, answer) => turns.answered(turnId, generation, answer),
            answerFailed: (turnId, generation) => turns.answerFailed(turnId, generation),
            delivered: (turnId) => turns.delivered(turnId),
        },
        voiceIn: async (bytes) => {
            const audio = await length.muLaw(bytes, await longestSeconds());
            return audio ? speechAtWorker(workerSpeechUrl(worker.url), worker.secret, audio) : 'unknown';
        },
    };
}

let shared: NoteHearingService | null | undefined;

/** One hearing for the whole bot server, so a note is heard once whether it came by direct message or in nearby chat. */
export function sharedNoteHearing(admin: AdminApiService, env: NodeJS.ProcessEnv = process.env): NoteHearingService | null {
    if (shared === undefined) shared = buildNoteHearing(admin, env);
    return shared;
}
