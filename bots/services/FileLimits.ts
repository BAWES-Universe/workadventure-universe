/** Sizes in Orbit's file limits response use 1024 × 1024 bytes per MB, as in the uploader. */
export const MiB = 1024 * 1024;

/** Only the fields consumed by the bot server. Person-to-person uploads have a separate policy. */
export const BOT_FILE_DEFAULTS = Object.freeze({
    brickFileMb: 10,
    filesPerSend: 10,
    brickReadMb: 25,
    brickImageMb: 25,
    brickMakeMb: 8,
    brickMakeCells: 250_000,
    brickMakeTabs: 50,
    brickSendMb: 50,
    guestFiles: 10,
    guestFileMb: 15,
    guestTurnMb: 40,
    computerInputMb: 25,
    brickSheetRows: 200,
    brickSheetColumns: 100,
    brickSheetLinks: 100,
    brickSheetCellChars: 2000,
    brickSheetTabs: 5000,
});

type LimitName = keyof typeof BOT_FILE_DEFAULTS;
export type BotFileLimits = Readonly<Record<LimitName, number>>;

// Keep the deployed reader reservation, inline image allocation, synchronous workbook writer,
// guest receipt/turn budgets and computer transfer contract intact. The signed-in chat transport
// takes 50 MB. A made file has to pass the 10 MB service uploader as well.
const ceilings: BotFileLimits = { ...BOT_FILE_DEFAULTS, brickFileMb: 50, brickMakeMb: 10 };
let current: BotFileLimits = BOT_FILE_DEFAULTS;

/** Readers hold one snapshot across async work. A refresh replaces it, never mutates it. */
export function botFileLimits(): BotFileLimits {
    return current;
}

/** A missing or malformed value uses the original default or the last stricter value.
 * A partial response must never loosen a restriction by accident. */
export function applyFileLimits(values: unknown): boolean {
    const fields = values && typeof values === 'object' && !Array.isArray(values) ? (values as Record<string, unknown>) : {};
    const next = {} as Record<LimitName, number>;
    let valid = true;
    for (const key of Object.keys(BOT_FILE_DEFAULTS) as LimitName[]) {
        const value = fields[key];
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
            next[key] = Math.min(BOT_FILE_DEFAULTS[key], current[key]);
            valid = false;
        } else {
            next[key] = Math.min(value, ceilings[key]);
            if (value > ceilings[key]) valid = false;
        }
    }
    // A file a Brick takes and cannot open helps nobody.
    next.brickFileMb = Math.min(next.brickFileMb, BOT_FILE_DEFAULTS.brickReadMb);
    current = Object.freeze(next);
    return valid;
}
