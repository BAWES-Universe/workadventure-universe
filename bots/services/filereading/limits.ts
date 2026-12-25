/**
 * The bounds every reader keeps. They are ceilings for what a shared bot server can take on, not promises about what a person
 * may send. Orbit controls spreadsheet previews. Archive and Office expansion guards remain deployment settings.
 */

import { BOT_FILE_DEFAULTS, type BotFileLimits, MiB } from '../FileLimits';

/** Sent with the parser job so the isolated child never needs settings access.
 * Listing fewer tab names does not prevent reading the contents of those tabs. */
export function sheetPreview(limits: BotFileLimits) {
    return {
        previewRows: limits.brickSheetRows,
        maxColumns: limits.brickSheetColumns,
        maxLinksPerTab: limits.brickSheetLinks,
        maxCellChars: limits.brickSheetCellChars,
        maxTabsListed: limits.brickSheetTabs,
    };
}

export type SheetPreview = ReturnType<typeof sheetPreview>;

function fromEnv(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? Math.floor(value) : fallback;
}

export const READ_LIMITS = {
    /** A ZIP archive (step 4): the first ceilings, to be measured before they are widened. */
    zip: {
        /** The most entries listed and the most files read; one level only (an archive inside it is listed, never opened). */
        maxEntries: fromEnv('BOT_ZIP_MAX_ENTRIES', 1000, 1, 10_000),
        /** The most one file inside may unpack to. */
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
    sheet: sheetPreview(BOT_FILE_DEFAULTS),
    /** The most bytes a reader may write back to the bot server. */
    maxOutputBytes: 64 * MiB,
};

/** The file reader's own switches (read when used, so a change needs no restart of anything but the setting). */
export function zipReadingOn(): boolean {
    return (process.env.BOT_ZIP_READING ?? 'on').trim().toLowerCase() !== 'off';
}
