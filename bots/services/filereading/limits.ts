/**
 * The bounds every reader keeps. They are ceilings for what a shared bot server can take on, not promises about what a person
 * may send: a file past one is read as far as is safe and says what it could not read. Each can be moved by an environment
 * variable on the bot server (a number, in the unit written), so an operator can tighten one without a release.
 */

function fromEnv(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? Math.floor(value) : fallback;
}

const MiB = 1024 * 1024;

export const READ_LIMITS = {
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
        maxTabsListed: 300,
    },
    /** The most bytes a reader may write back to the bot server. */
    maxOutputBytes: 64 * MiB,
};
