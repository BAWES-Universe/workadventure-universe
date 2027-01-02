/**
 * Keeps the files people send a bot, and the files it sends them, on Orbit's list (#1508), in the background: a reply never waits for it, and a
 * failure here never touches the reply. Each file is added (one retry when Orbit could not be reached), its note in
 * the history gets the short id Orbit gave, and its text is kept in pieces: the text the reply already read when that
 * was all of it, or the whole file read again afterwards, up to "Text kept from a file".
 *
 * Nothing about a file (its name, its text) is ever logged.
 */
import { createHash } from 'node:crypto';
import type { AdminApiService, ArtifactCall, BotFileSummary } from '../server/AdminApiService';
import type { MemoryForgetNotice } from '../memory/ForgetNotice';
import { FileParser } from './FileParser';
import { keptTextOf, kindOf, piecesOf, storeOf, TEXT_PIECE_CHARS, type ChatUpload, type FileKind, type MadeWith, type SentMedia } from './ChatFiles';
import { playerIdOf } from '../utils/playerId';
import { isOwnUpload } from './OurUploads';

/** Waited before the one retry of an add Orbit did not answer. */
const RETRY_AFTER_MS = 2_000;
/** Whole files read again at once, so a burst of uploads doesn't load a small server that hosts every bot. */
const READS_AT_ONCE = 2;
/** When the file reader was busy for a file being kept, it is asked again after these waits, and then given up (the file stays listed, its text not kept). */
const BUSY_RETRY_AFTER_MS = [10_000, 30_000, 90_000];
/** The longest line Orbit takes with a file. */
const MAX_LINE_SENT = 2_000;
/** The most people Orbit takes as having been there with a file. */
const MAX_OTHERS_SENT = 200;

export interface FileJob {
    call: ArtifactCall;
    /** Who the bot server knows the person as (their uuid), so a Forget for them drops what is still waiting. */
    personRef: string | null;
    upload: ChatUpload;
    kind: FileKind;
    /** Who sent it: the person (the default), or the bot. */
    source?: 'person' | 'bot';
    /** For a file the bot sent: the tool that made it and what the bot asked it for, when it was made this visit. */
    made?: MadeWith | null;
    /** One line about it (a caption it was sent with), for the bot's notes and for search. */
    line?: string | null;
    pages?: number | null;
    /** The whole text, when the reply already read all of it. */
    text?: string | null;
    /** Read the whole file again afterwards, when the reply read only part of it. */
    readAgain?: { mimeType: string } | null;
    /** "Text kept from a file": text past it is not sent, since Orbit would turn it down. */
    maxTextChars: number;
    /** Called with the short id once Orbit gave one. */
    onRef?: (ref: string) => void;
    /** Orbit did not keep it because the person's Drive is full. */
    onFull?: () => void;
    /**
     * Everyone else who was in the bubble or meeting room when it was put in the chat (game #1993), by who they are.
     * Left out or empty: nobody else was there, so the file stays with its person.
     */
    others?: string[];
}

type Parse = typeof FileParser.parseFile;

/**
 * A file the bot sent, to keep: named as it was sent (or by its link), with the tool that made it. A document's text
 * is read afterwards, up to "Text kept from a file", so finding it later finds its words.
 */
export function sentMediaJob(
    item: SentMedia,
    where: { call: ArtifactCall; personRef: string | null; maxTextChars: number; others?: string[] },
    made: MadeWith | null
): FileJob {
    let fromLink = '';
    try {
        fromLink = decodeURIComponent(new URL(item.url).pathname.split('/').pop() ?? '');
    } catch {
        fromLink = '';
    }
    const name = item.fileName?.trim() || fromLink || item.mediaType || 'file';
    const upload: ChatUpload = { url: item.url, name, mimeType: item.mimeType || null, mediaType: item.mediaType };
    const kind = kindOf(upload);
    return {
        ...where,
        upload,
        kind,
        source: 'bot',
        made,
        line: item.caption?.trim() || null,
        ...(kind === 'document' && upload.mimeType && where.maxTextChars > 0 ? { readAgain: { mimeType: upload.mimeType } } : {}),
    };
}

/** Text up to `max` characters, never ending in half an emoji. */
function clipped(text: string, max: number): string {
    if (text.length <= max) return text;
    const end = /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') ? max - 1 : max;
    return text.slice(0, Math.max(0, end));
}

/** As PersistentMemory: an older Orbit repeats a Forget for a minute; one with an id until it is reported. */
const FORGET_REPEAT_WINDOW_MS = 2 * 60 * 1000;
const FORGET_ROW_KEEP_MS = 24 * 60 * 60 * 1000;

export class ChatFileKeeper {
    /** Counts up on each Forget, per bot ("*" for everyone) and per person, so work started before it stops. */
    private forgets = new Map<string, number>();
    /** Forgets already counted, by "botId|row:<id>" (or "botId|*" and "botId|uuid:<uuid>"), until when each is left out. */
    private applied = new Map<string, number>();
    private reads: (() => Promise<void>)[] = [];
    private reading = 0;
    /** Fingerprints being taken, in turn. */
    private prints: Promise<void> = Promise.resolve();
    /** Reads in the file reader or waiting for it, by bot and person, so a Forget can end them (their process is stopped). */
    private inFlight = new Map<string, Set<AbortController>>();
    /** Reads waiting for their retry (the file reader was busy), by bot and person, so a Forget drops them with the file's link they hold. */
    private waitingRetries = new Map<string, Set<{ cancel: () => void }>>();

    constructor(
        private parse: Parse = (url, mimeType, maxChars, options) => FileParser.parseFile(url, mimeType, maxChars, options),
        private retryAfterMs = RETRY_AFTER_MS,
        private busyRetryAfterMs: number[] = BUSY_RETRY_AFTER_MS,
        /** The content's fingerprint, which tells the Drive a second copy of a file from another file. */
        private fingerprint: (url: string, sizeBytes: number | null) => Promise<Fingerprint | null> = () => Promise.resolve(null)
    ) {}

    /**
     * Keep the files of one message. First each goes on their list, one after the other, so their notes get their ids in the order they were sent, and `listed` is called: a
     * computer job ordered with them waits for that. Their text is written after, so a long document holds no id back.
     * Never throws; resolves with the ids given (null for a file that wasn't kept).
     */
    keepAll(admin: AdminApiService, jobs: FileJob[], listed?: () => void): Promise<(string | null)[]> {
        // A Forget from here on stops what is kept of every file of this message
        const asked = jobs.map((job) => ({ job, epoch: this.epochOf(job.call.botId, job.personRef) }));
        return (async () => {
            const added: Array<{ job: FileJob; ref: string | null; wanted: () => boolean }> = [];
            for (const { job, epoch } of asked) {
                const wanted = () => this.epochOf(job.call.botId, job.personRef) === epoch;
                const ref = (await this.add(admin, job, wanted))?.ref ?? null;
                added.push({ job, ref, wanted });
                if (ref && wanted()) {
                    job.onRef?.(ref);
                    this.keepFingerprint(admin, job, ref, wanted);
                }
            }
            listed?.();
            for (const { job, ref, wanted } of added) if (ref && wanted()) await this.keepContent(admin, job, ref, wanted);
            return added.map((one) => one.ref);
        })();
    }

    /**
     * Drop what is still waiting for people Orbit asked the bot to forget. Orbit repeats a Forget in its answers until it
     * is reported (#493), so each one counts once, by its id (or, from an older Orbit, by who it names for a while), and
     * a file sent after it is kept.
     */
    forget(botId: string, notice: MemoryForgetNotice): void {
        const now = Date.now();
        for (const [key, keepUntil] of this.applied) if (now > keepUntil) this.applied.delete(key);
        const once = (key: string, keepMs: number) => {
            if (this.applied.has(`${botId}|${key}`)) return false;
            this.applied.set(`${botId}|${key}`, now + keepMs);
            return true;
        };
        const bump = (key: string) => {
            this.forgets.set(key, (this.forgets.get(key) ?? 0) + 1);
            // What is being read for them stops now: its process is ended and nothing it found is kept
            const [bot, who] = key.split('|');
            for (const [flightKey, controllers] of this.inFlight) {
                const [flightBot, flightWho] = flightKey.split('|');
                if (flightBot === bot && (who === '*' || flightWho === who)) for (const controller of controllers) controller.abort();
            }
            // A read waiting out its retry is dropped too: its timer would keep the job and its upload link (and `idle()` waiting for it)
            for (const [retryKey, waiting] of this.waitingRetries) {
                const [retryBot, retryWho] = retryKey.split('|');
                if (retryBot === bot && (who === '*' || retryWho === who)) for (const entry of [...waiting]) entry.cancel();
            }
        };
        if (notice.rows && notice.rows.length > 0) {
            for (const row of notice.rows) {
                if (once(`row:${row.id}`, FORGET_ROW_KEEP_MS)) bump(`${botId}|${row.userUuid ? playerIdOf(row.userUuid) : '*'}`);
            }
            return;
        }
        if (notice.everyone && once('*', FORGET_REPEAT_WINDOW_MS)) bump(`${botId}|*`);
        for (const uuid of notice.userUuids) if (once(`uuid:${uuid}`, FORGET_REPEAT_WINDOW_MS)) bump(`${botId}|${playerIdOf(uuid)}`);
    }

    private epochOf(botId: string, personRef: string | null): string {
        return `${this.forgets.get(`${botId}|*`) ?? 0}:${personRef ? (this.forgets.get(`${botId}|${playerIdOf(personRef)}`) ?? 0) : 0}`;
    }

    private async keepContent(admin: AdminApiService, job: FileJob, ref: string, wanted: () => boolean): Promise<void> {
        // A file with text to keep (null: it could not be read, which Orbit is told)
        if (job.text !== undefined) {
            await this.keepText(admin, job, ref, job.text, wanted);
        } else if (job.readAgain) {
            const readAgain = job.readAgain;
            // A Forget names a person by their saved id, which is never their email (#505)
            const flightKey = `${job.call.botId}|${playerIdOf(job.personRef ?? '')}`;
            const attempt = (n: number): void =>
                this.queueRead(async () => {
                    if (!wanted()) return;
                    let text: string | null = null;
                    let busy = false;
                    const controller = new AbortController();
                    const flight = this.inFlight.get(flightKey) ?? new Set<AbortController>();
                    flight.add(controller);
                    this.inFlight.set(flightKey, flight);
                    try {
                        const parsed = await this.parse(job.upload.url, readAgain.mimeType, job.maxTextChars, {
                            owner: flightKey,
                            botId: job.call.botId,
                            priority: 'background',
                            signal: controller.signal,
                        });
                        busy = parsed.outcome === 'busy';
                        text = keptTextOf(parsed);
                    } catch {
                        text = null;
                    } finally {
                        flight.delete(controller);
                        if (flight.size === 0) this.inFlight.delete(flightKey);
                    }
                    if (!wanted()) return;
                    // The file reader was busy, which says nothing about the file: ask again later, and do not mark its text as failed
                    if (busy && n < this.busyRetryAfterMs.length) {
                        this.retrying += 1;
                        const waiting = this.waitingRetries.get(flightKey) ?? new Set<{ cancel: () => void }>();
                        this.waitingRetries.set(flightKey, waiting);
                        let settled = false;
                        // Counted down exactly once: when the wait ends, or when a Forget drops it
                        const settle = (): boolean => {
                            if (settled) return false;
                            settled = true;
                            this.retrying -= 1;
                            waiting.delete(entry);
                            if (waiting.size === 0) this.waitingRetries.delete(flightKey);
                            return true;
                        };
                        const timer = setTimeout(() => {
                            if (!settle()) return;
                            if (wanted()) attempt(n + 1);
                        }, this.busyRetryAfterMs[n]);
                        const entry = {
                            cancel: () => {
                                if (settle()) clearTimeout(timer);
                            },
                        };
                        waiting.add(entry);
                        timer.unref?.();
                        return;
                    }
                    if (busy) return;
                    await this.keepText(admin, job, ref, text, wanted);
                });
            attempt(0);
        }
    }

    /** One at a time, after the file is on the list, so no note's id and no reply waits for a download. */
    private keepFingerprint(admin: AdminApiService, job: FileJob, ref: string, wanted: () => boolean): void {
        this.prints = this.prints.then(async () => {
            if (!wanted()) return;
            const found = await this.fingerprint(job.upload.url, job.upload.sizeBytes ?? null);
            if (!found || !wanted()) return;
            try {
                // Its size goes too: a file that came with none is then counted in the Drive
                await admin.keepBotFileFingerprint(job.call, ref, found.sha256, found.sizeBytes);
            } catch {
                // Only a second copy of it would go unnoticed
            }
        });
    }

    private async add(admin: AdminApiService, job: FileJob, wanted: () => boolean): Promise<BotFileSummary | null> {
        const { upload } = job;
        // Whether the stored file is known to be theirs, so Orbit may remove it with the row: one the person sent nearby with the
        // uploader's receipt, or one this server uploaded for what the Brick sent. (A direct chat file they sent needs no saying)
        const person = job.call.person.identifier;
        const uploadProven =
            job.source === 'bot'
                ? job.call.chat.kind === 'dm' && !!person && isOwnUpload(upload.url, job.call.botId, person)
                : job.call.chat.kind === 'nearby' && upload.uploadProven === true;
        const file = {
            source: job.source ?? ('person' as const),
            kind: job.kind,
            name: upload.name,
            mimeType: upload.mimeType ?? null,
            sizeBytes: upload.sizeBytes ?? null,
            store: storeOf(upload.url),
            ...(uploadProven ? { uploadProven } : {}),
            lengthSeconds: upload.lengthSeconds != null ? Math.round(upload.lengthSeconds) : null,
            pages: job.pages ?? null,
            // Orbit takes a line up to 2,000 characters, and keeps its first 300
            ...(job.line ? { line: clipped(job.line, MAX_LINE_SENT) } : {}),
            // Orbit takes a prompt up to one piece of text
            ...(job.made ? { madeWith: job.made.with, madePrompt: job.made.prompt === null ? null : clipped(job.made.prompt, TEXT_PIECE_CHARS) } : {}),
            // Who else was there (#1993): only in a bubble or meeting room, and only people the bot can name
            ...(job.call.chat.kind === 'nearby' && job.others?.length ? { others: job.others.slice(0, MAX_OTHERS_SENT) } : {}),
        };
        for (let attempt = 0; attempt < 2; attempt++) {
            // A Forget during the wait before asking again (the measuring, or an Orbit out of reach) ends it here
            if (!wanted()) return null;
            try {
                return (await admin.addBotFile(job.call, file)).file;
            } catch (error) {
                const code = (error as { code?: string })?.code;
                // Sent without its size, a file needs room for the largest that can be measured: measured, a small one may still fit
                if (code === 'drive_full' && !file.sizeBytes) {
                    const measured = await this.fingerprint(upload.url, null);
                    if (measured) {
                        file.sizeBytes = measured.sizeBytes;
                        // Asked again with its size, which is not one of the tries for an Orbit that could not be reached
                        attempt--;
                        continue;
                    }
                }
                // Orbit said no (or has no list yet): trying again gives the same answer
                if (code !== 'orbit_unavailable' || attempt > 0) {
                    console.warn(`[ChatFileKeeper] A file for bot ${job.call.botId} was not kept (${code ?? 'error'})`);
                    if (code === 'drive_full' && wanted()) job.onFull?.();
                    return null;
                }
                await new Promise((resolve) => setTimeout(resolve, this.retryAfterMs));
            }
        }
        return null;
    }

    /** The text in pieces, in order; or that it could not be read. */
    private async keepText(admin: AdminApiService, job: FileJob, ref: string, text: string | null, wanted: () => boolean): Promise<void> {
        // "Text kept from a file" is 0: no text is kept
        if (job.maxTextChars <= 0) return;
        try {
            if (text === null) {
                await admin.keepBotFileText(job.call, ref, { failed: true });
                return;
            }
            for (const piece of piecesOf(clipped(text, job.maxTextChars))) {
                if (!wanted()) return;
                await admin.keepBotFileText(job.call, ref, piece);
            }
        } catch (error) {
            console.warn(`[ChatFileKeeper] A file's text for bot ${job.call.botId} was not kept (${(error as { code?: string })?.code ?? 'error'})`);
        }
    }

    private queueRead(read: () => Promise<void>): void {
        this.reads.push(read);
        this.nextRead();
    }

    private nextRead(): void {
        while (this.reading < READS_AT_ONCE && this.reads.length > 0) {
            const read = this.reads.shift()!;
            this.reading++;
            void read()
                .catch(() => undefined)
                .finally(() => {
                    this.reading--;
                    this.nextRead();
                });
        }
    }

    /** Reads that were told the file reader was busy and are waiting to ask again. */
    private retrying = 0;

    /** Resolves once every read waiting, running or waiting to ask again has finished (for tests). */
    async idle(): Promise<void> {
        while (this.reading > 0 || this.reads.length > 0 || this.retrying > 0) await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

/** One keeper for the bot server: direct messages and every bubble share it. */
/** The largest file fingerprinted: the size the file reader takes too. A bigger one is only never counted as a copy. */
const FINGERPRINT_MAX_BYTES = 25 * 1024 * 1024;

export interface Fingerprint {
    sha256: string;
    sizeBytes: number;
}

export async function fingerprintOf(url: string, sizeBytes: number | null): Promise<Fingerprint | null> {
    if (sizeBytes !== null && sizeBytes > FINGERPRINT_MAX_BYTES) return null;
    try {
        const bytes = await FileParser.fetchBytes(url, FINGERPRINT_MAX_BYTES);
        if (bytes.byteLength === 0) return null;
        return { sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex'), sizeBytes: bytes.byteLength };
    } catch {
        return null;
    }
}

export const chatFileKeeper = new ChatFileKeeper(undefined, undefined, undefined, fingerprintOf);
