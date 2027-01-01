/**
 * The bounds every reader keeps. They are ceilings for what a shared bot server can take on, not promises about what a person
 * may send: a file past one is read as far as is safe and says what it could not read. Each can be moved by an environment
 * variable on the bot server (a number, in the unit written), so an operator can tighten one without a release.
 */

import type { ZipSizeLimits } from './types';

function fromEnv(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? Math.floor(value) : fallback;
}

const MiB = 1024 * 1024;

export const READ_LIMITS = {
    /** A ZIP archive (step 4): the first ceilings, to be measured before they are widened. */
    zip: {
        /** The most entries listed and the most files read; one level only (an archive inside it is listed, never opened). */
        maxEntries: fromEnv('BOT_ZIP_MAX_ENTRIES', 1000, 1, 10_000),
        /** The most one file inside may unpack to. Orbit's Limits page sets this one and the next; these are for an Orbit that does not. */
        maxMemberBytes: fromEnv('BOT_ZIP_MAX_MEMBER_MB', 5, 1, 64) * MiB,
        /** The most all of them may unpack to together, counting what an Office file inside unpacks to as well. */
        maxTotalBytes: fromEnv('BOT_ZIP_MAX_TOTAL_MB', 50, 1, 512) * MiB,
        /** The share of the kept text the contents list may take. */
        indexShare: 0.35,
    },
    /** An Office file (.docx, .xlsx): what its parts may unpack to. Checked while they are unpacked, never from the headers alone. */
    office: {
        maxEntries: fromEnv('BOT_OFFICE_MAX_ENTRIES', 5000, 10, 50_000),
        maxEntryBytes: fromEnv('BOT_OFFICE_MAX_PART_MB', 192, 1, 1024) * MiB,
        maxTotalBytes: fromEnv('BOT_OFFICE_MAX_TOTAL_MB', 256, 1, 2048) * MiB,
    },
    /** A spreadsheet's preview. */
    sheet: {
        /** Rows shown from each tab; one more is read, to know that the tab goes on. */
        previewRows: 200,
        maxColumns: 100,
        maxLinksPerTab: 100,
        maxCellChars: 2000,
        /** The most tabs listed by name. */
        maxTabsListed: 5000,
    },
    /**
     * A PDF's pages as pictures. The size is the one a model sees without shrinking it (Claude's standard tier: 1568 px on the long
     * edge and 1568 patches of 28 px), and past 20 pictures the Claude API holds a request to stricter limits:
     * https://platform.claude.com/docs/en/build-with-claude/vision
     */
    pages: {
        /** The most page pictures one reply is given, across all its files. */
        perReply: 20,
        /**
         * The most time drawing takes for one message, however many PDFs it has: a guest's device waits 130 s and the model is given
         * up to 90 s of that (GUEST_REPLY_CEILING_MS), so a file that draws slowly must leave the rest to the words' answer.
         */
        drawMs: 20_000,
        longEdge: 1568,
        maxPatches: 1568,
        patch: 28,
        jpegQuality: 85,
        /** A small page is drawn no larger than this many times its own size. */
        maxScale: 3,
        /** A picture inside a page with more pixels than this is left out rather than unpacked. */
        maxImagePixels: 40_000_000,
    },
    /** The most bytes a reader may write back to the bot server. */
    maxOutputBytes: 64 * MiB,
};

let served: ZipSizeLimits = {};
/** Whether any answer has brought Orbit's ZIP sizes (or an older Orbit's lack of them) since this server started. */
let heard = false;
let asks = 0;
let standing = 0;
let gate: ((botId?: string) => Promise<boolean>) | undefined;

/**
 * Taken just before Orbit is asked anything that answers with the ZIP sizes, and handed back with them: answers stand in the
 * order they were asked for, so one that lands late never replaces the answer to a newer ask.
 */
export function zipSizeAsk(): number {
    return ++asks;
}

/**
 * The ZIP sizes set on Orbit's Limits page, as they came with the newest answer for a bot. They are the same for every bot, so
 * that answer stands for all reads. One it does not send (an older Orbit), or one outside what this server can take, leaves the
 * reader's own.
 */
export function setZipSizeLimits(sizes: { zipTotalBytes?: number; zipFileBytes?: number }, ask: number = zipSizeAsk()): void {
    if (ask < standing) return;
    standing = ask;
    heard = true;
    const inRange = (bytes: number | undefined, most: number) => (bytes !== undefined && bytes >= MiB && bytes <= most * MiB ? Math.floor(bytes) : undefined);
    const maxTotalBytes = inRange(sizes.zipTotalBytes, 512);
    const maxMemberBytes = inRange(sizes.zipFileBytes, 64);
    served = { ...(maxTotalBytes ? { maxTotalBytes } : {}), ...(maxMemberBytes ? { maxMemberBytes } : {}) };
}

export function zipSizesHeard(): boolean {
    return heard;
}

/** How this server asks Orbit before it opens a ZIP. Every ZIP read goes through it, whatever asked for the read. */
export function setZipSizeGate(next: (botId?: string) => Promise<boolean>): void {
    gate = next;
}

/** One ZIP read's own sizes, asked for first; null when there are none to go by, and the ZIP is not to be opened. */
export async function zipSizesForRead(botId?: string): Promise<ZipSizeLimits | null> {
    if (gate && !(await gate(botId))) return null;
    return served;
}

/** As a server that has just started (tests). */
export function resetZipSizes(): void {
    served = {};
    heard = false;
    standing = 0;
}

/** Whether a file of this type is read as a ZIP archive. */
export function isZipType(mimeType: string): boolean {
    return ['application/zip', 'application/x-zip-compressed', 'application/x-zip'].includes(mimeType.toLowerCase());
}

export function zipSizeLimits(): ZipSizeLimits {
    return served;
}

/** The file reader's own switches (read when used, so a change needs no restart of anything but the setting). */
export function zipReadingOn(): boolean {
    return (process.env.BOT_ZIP_READING ?? 'on').trim().toLowerCase() !== 'off';
}
