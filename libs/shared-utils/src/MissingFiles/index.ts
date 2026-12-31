/**
 * The row under a Brick's reply when a file that was to go with it did not arrive (game #2247; words and the "Send again" button approved 31 Dec 2026).
 *
 * It is a notice the bot server writes: its plain words are the body (for chat apps that cannot draw the row), and the field carries the names and counts, so
 * the game draws the same words in the reader's language with the button. A tap sends an event that names the card and nothing else; which files go again is
 * read by the bot server from what it kept, never from the tap or the card. The server edits the same notice once it has tried.
 */

/** The field of a bot's notice that carries the row. */
export const FILES_MISSING_FIELD = "universe.files_missing";
/** The event a tap on "Send again" sends. */
export const FILES_SEND_AGAIN_EVENT = "universe.files.send_again";
export const FILES_MISSING_VERSION = 1;
/** How many names a line spells out before it says "and N more". */
export const FILES_MISSING_NAMES_MAX = 5;
const NAME_MAX = 64;
const ID_MAX = 255;
const COUNT_MAX = 1000;

export interface MissingFilesCounts {
    /** How many files were to go. */
    total: number;
    /** Files that surely did not arrive, by name. */
    missing: string[];
    missingMore: number;
    /** Files the chat server never confirmed: they may be there. */
    unsure: string[];
    unsureMore: number;
}

export interface MissingFilesCard extends MissingFilesCounts {
    v: typeof FILES_MISSING_VERSION;
    /** What the bot server keeps the files under. */
    id: string;
    /** Goes up each time the card is edited; a tap names the one it saw, so a second press or a second device does nothing more. */
    round: number;
    /** There is a file that can still be sent. */
    again: boolean;
    /** Until when it can (ms). */
    until: number;
}

export type MissingFilesLanguage = "en" | "ar";

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const isCount = (value: unknown, max = COUNT_MAX): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;

function names(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || value.length > FILES_MISSING_NAMES_MAX) return undefined;
    return value.every((name) => typeof name === "string" && name.length > 0 && name.length <= NAME_MAX)
        ? (value as string[])
        : undefined;
}

export function parseMissingFilesCard(value: unknown): MissingFilesCard | undefined {
    const field = record(value);
    if (!field || field.v !== FILES_MISSING_VERSION) return undefined;
    const { id, round, total, missingMore, unsureMore, again, until } = field;
    if (typeof id !== "string" || !id || id.length > ID_MAX) return undefined;
    if (!isCount(round) || !isCount(total) || !isCount(missingMore) || !isCount(unsureMore)) return undefined;
    if (typeof again !== "boolean" || typeof until !== "number" || !Number.isFinite(until)) return undefined;
    const missing = names(field.missing);
    const unsure = names(field.unsure);
    if (!missing || !unsure || missing.length + missingMore + unsure.length + unsureMore > total) return undefined;
    return { v: FILES_MISSING_VERSION, id, round, total, missing, missingMore, unsure, unsureMore, again, until };
}

/** The names of a list, at most five spelled out, and how many more there are. */
export function namedAndMore(all: string[]): { names: string[]; more: number } {
    return {
        names: all.slice(0, FILES_MISSING_NAMES_MAX),
        more: Math.max(0, all.length - FILES_MISSING_NAMES_MAX),
    };
}

function listed(shown: string[], more: number): string {
    // Quoted, so a name somebody else wrote reads as a name in the history the Brick reads, never as words of its own
    const list = shown.map((name) => `“${name}”`).join(", ");
    return more > 0 ? `${list} and ${more} more` : list;
}

function listedArabic(shown: string[], more: number): string {
    // Each name keeps its own direction inside the Arabic line
    const list = shown.map((name) => `«\u2068${name}\u2069»`).join("، ");
    if (more <= 0) return list;
    if (more === 1) return `${list} وملف آخر`;
    if (more === 2) return `${list} وملفان آخران`;
    return `${list} و${more} ${more <= 10 ? "ملفات أخرى" : "ملفًا آخر"}`;
}

const ARABIC_NUMBERS = ["ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة", "عشرة"];
const arabicNumber = (n: number): string => ARABIC_NUMBERS[n - 3] ?? String(n);

/** "Two of the five arrived", with the numbers as words. */
function arabicArrived(arrived: number, total: number): string {
    const of = `من أصل ${arabicNumber(total)}`;
    if (arrived === 1) return `وصل ملف واحد ${of}.`;
    if (arrived === 2) return `وصل ملفان ${of}.`;
    if (arrived <= 10) return `وصلت ${arabicNumber(arrived)} ملفات ${of}.`;
    return `وصل ${arrived} ملفًا ${of}.`;
}

function arabicNone(total: number): string {
    if (total === 2) return "لم يصل أيّ من الملفين.";
    const number = ARABIC_NUMBERS[total - 3];
    return number ? `لم يصل أيّ من الملفات ال${number}.` : `لم يصل أيّ من الملفات الـ${total}.`;
}

/** The words of the row, or nothing when every file arrived. */
export function missingFilesLine(counts: MissingFilesCounts, language: MissingFilesLanguage): string {
    const arabic = language === "ar";
    const gone = counts.missing.length + counts.missingMore;
    const doubted = counts.unsure.length + counts.unsureMore;
    const arrived = Math.max(0, counts.total - gone - doubted);
    const list = arabic ? listedArabic : listed;
    const lines: string[] = [];
    if (gone > 0 && gone === counts.total && gone > 1) {
        lines.push(arabic ? arabicNone(gone) : `None of the ${gone} files arrived.`);
    } else if (gone > 1 && arrived > 0) {
        const which = list(counts.missing, counts.missingMore);
        lines.push(
            arabic
                ? `${arabicArrived(arrived, counts.total)} لم يصل: ${which}.`
                : `${arrived} of ${counts.total} files arrived. Missing: ${which}.`
        );
    } else if (gone > 0) {
        const which = list(counts.missing, counts.missingMore);
        lines.push(arabic ? `لم يصل ${which}.` : `${which} didn’t arrive.`);
    }
    // A file that may have arrived is never called missing: the person may be looking at it
    if (doubted > 0) {
        const which = list(counts.unsure, counts.unsureMore);
        lines.push(arabic ? `لم نتمكّن من تأكيد وصول ${which}.` : `Couldn’t confirm that ${which} arrived.`);
    }
    return lines.join(" ");
}

/** The reply said a file was attached and none went with it. */
export function noFileLine(language: MissingFilesLanguage): string {
    return language === "ar" ? "لم يُرفق أيّ ملف." : "No file was attached.";
}

/** The plain words once a "Send again" brought every file: for other chat apps, and for the Brick's memory. */
export function filesArrivedLine(all: string[], language: MissingFilesLanguage): string {
    const { names: shown, more } = namedAndMore(all);
    if (language === "ar") return `وصل: ${listedArabic(shown, more)}.`;
    return `${listed(shown, more)} arrived.`;
}

export interface SendAgainContent {
    v: typeof FILES_MISSING_VERSION;
    files: string;
    round: number;
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
}

export function sendAgainContent(card: Pick<MissingFilesCard, "id" | "round">, cardEventId: string): SendAgainContent {
    return {
        v: FILES_MISSING_VERSION,
        files: card.id,
        round: card.round,
        "m.relates_to": { rel_type: "m.reference", event_id: cardEventId },
    };
}

/** A "Send again" tap as the bot server takes it, or undefined. */
export function parseSendAgain(value: unknown): { files: string; round: number; cardEventId: string } | undefined {
    const content = record(value);
    if (!content || content.v !== FILES_MISSING_VERSION) return undefined;
    const relation = record(content["m.relates_to"]);
    const { files, round } = content;
    if (typeof files !== "string" || !files || files.length > ID_MAX || !isCount(round)) return undefined;
    return relation?.rel_type === "m.reference" &&
        typeof relation.event_id === "string" &&
        relation.event_id.length > 0 &&
        relation.event_id.length <= ID_MAX
        ? { files, round, cardEventId: relation.event_id }
        : undefined;
}
