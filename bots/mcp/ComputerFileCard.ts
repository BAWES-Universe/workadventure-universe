/**
 * The cards of a chat file going to the Brick's computer (file reading, steps 6 and 7): the ask-first card and the "computer is off" card.
 *
 * They are ordinary approval cards (`ToolApprovals`): Orbit keeps the saved action with the exact arguments that were shown, one tap wins, the card closes when nobody answers
 * (the Brick's own card wait: 10 minutes unless the owner gave more time, RFC 6749 section 4.1.2), and a person who writes something else closes it. What is special is here:
 *  - the tool names (they are never an MCP tool: the game finds them itself and runs them itself);
 *  - the arguments, read strictly: the model proposes, but the file, the job and the room are what the person SEES on the card and what the tap runs, nothing else;
 *  - the card's words (one line each for File, Job, Where, Who pays, Kept, Stop, as the approved mock shows them), and its two buttons;
 *  - the gate's verdict: always "ask", never remembered (`deletesOrSends`: no "allow more"), so every job asks again.
 *
 * Nothing here starts anything: the start is `startFileJob` in `ComputerFileJob.ts`, run only by the tap.
 */
import type { ToolServerEntry } from './MCPConnector';
import type { AskLine, CardWords } from './ApprovalCard';
import type { GateDecision } from './ToolGate';

/** The saved action of the ask-first card. */
export const COMPUTER_FILE_JOB_TOOL = 'start_computer_job_with_file';
/** The saved action of the card that says the computer is off. A tap on "It's on" asks the first card again when it is. */
export const COMPUTER_FILE_OFF_TOOL = 'computer_off_for_file';

/** The model's tool that proposes the first card (see `ai/ComputerFileJob.ts`). */
export const OFFER_FILE_TOOL = 'offer_computer_for_file';

/** What the Brick is told about it, with the rest of its computer's instructions. */
export const OFFER_FILE_NOTE =
    'A file they sent that you cannot read or work on in chat, but your computer could: use offer_computer_for_file (never use_computer, never start it yourself). It shows them a card to review; they tap it, and only then it starts. Say in one short line that you asked, and wait.';

/** What the two tools are as the saved action knows them (a changed fingerprint means the tool changed: nothing runs). */
export const COMPUTER_FILE_JOB_FINGERPRINT = 'universe-computer-file-job-v1';
export const COMPUTER_FILE_OFF_FINGERPRINT = 'universe-computer-file-off-v1';
/** The settings revision these cards are judged under: they have no setting of their own, so it never moves. */
export const COMPUTER_FILE_POLICY = 1;

/** The largest file the computer is given: the chat reader's own download cap, Gmail's and Outlook's attachment limit (25 MB). Orbit enforces the same number. */
export const HANDOFF_MAX_BYTES = 25 * 1024 * 1024;

export const isComputerFileTool = (name: string): boolean => name === COMPUTER_FILE_JOB_TOOL || name === COMPUTER_FILE_OFF_TOOL;

/** The server these two actions are saved under. It is ours and no App can be it: a tool of an App that has one of these NAMES is that App's tool, with its own card, gate and run. */
export const FILE_JOB_SERVER = 'universe-computer';
/** Whether a saved action or a call is one of the two built-in cards: the name AND the server are ours. Never the name alone. */
export const isBuiltInFileAction = (toolName: string, serverId: string | null | undefined): boolean => serverId === FILE_JOB_SERVER && isComputerFileTool(toolName);

/** The longest job text a card takes: the card shows all of it, and the same words are what the computer is given. */
export const BRIEF_MAX = 1500;
/** The longest line the card holds (the card and the chat client both cut a line here): a job text whose card line, with its quotes and added backslashes, is longer is never accepted, so the card shows ALL of what is sent. */
export const CARD_LINE_MAX = 2000;

/** What the person is shown and what the tap runs. */
export interface FileJobArgs {
    /** The file's short id, `f12`. */
    file: string;
    /** Its name, as Orbit keeps it (for the card's words only: Orbit reads the file from its own record at the start). */
    name: string;
    /** Its size in bytes, from Orbit's record. */
    bytes: number;
    /** The job, in a few plain words: the title the bar shows. */
    job: string;
    /** Everything the computer needs, in the person's words. */
    details: string;
    /** False when the job only looks and writes nothing anywhere. */
    writes: boolean;
    /** The direct chat the offer was made in: the job's result goes back to it. */
    room: string;
    /** The file is one zip (or another archive): the card says the whole file goes over. */
    archive: boolean;
}

/** Control characters, line separators, zero-width characters, direction marks (LRM, RLM, Arabic letter mark, embeddings, isolates) and the byte-order mark: never in a name or a line of a card. */
const UNSAFE = new RegExp(
    '[' + '\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f' + [0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0xfeff].map((code) => String.fromCharCode(code)).join('') + String.fromCharCode(0x202a) + '-' + String.fromCharCode(0x202e) + String.fromCharCode(0x2066) + '-' + String.fromCharCode(0x2069) + ']',
    'g'
);

/** Letters of other alphabets that are drawn like a Latin letter (Cyrillic and Greek): a word written with one of them reads as the plain word to a person. */
const LOOK_ALIKE_LETTERS: Record<string, string> = {
    '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0443': 'y', '\u0456': 'i', '\u0455': 's', '\u0458': 'j', '\u0501': 'd', '\u04bb': 'h', '\u051b': 'q', '\u051d': 'w',
    '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041a': 'K', '\u041c': 'M', '\u041d': 'H', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T', '\u0425': 'X', '\u0406': 'I', '\u0405': 'S',
    '\u03bf': 'o', '\u03c1': 'p', '\u03bd': 'v', '\u03b9': 'i', '\u03ba': 'k', '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0396': 'Z', '\u0397': 'H', '\u0399': 'I', '\u039a': 'K', '\u039c': 'M', '\u039d': 'N', '\u039f': 'O', '\u03a1': 'P', '\u03a4': 'T', '\u03a5': 'Y', '\u03a7': 'X',
};

const fold = (text: string): string => text.replace(/[\u0370-\u03ff\u0400-\u052f]/g, (ch) => LOOK_ALIKE_LETTERS[ch] ?? ch);

/** Every format character (zero-width, joiners, direction marks, soft hyphen, the Mongolian vowel separator, BOM...) and every control character, NUL included. */
const HIDDEN = /[\p{Cf}\p{Cc}\u00ad\u180e]/gu;

/**
 * The job's words the way a person reads them, for the one question "does this hold a password or a key": the wide and styled forms of letters as plain ones, look-alike letters of other alphabets as the
 * Latin letter they are drawn like, and the invisible and control characters as spaces (the way the card line is made).
 */
export function readAsPlain(text: string): string {
    return fold(text.normalize('NFKC').replace(UNSAFE, ' ').replace(HIDDEN, ' '));
}

/** The same with the invisible and control characters taken out, not spaced: "pass" + NUL + "word" reads as one word. */
export function readAsJoined(text: string): string {
    return fold(text.normalize('NFKC').replace(HIDDEN, ''));
}

export const plain = (value: unknown, max: number, oneLine = true): string | null => {
    if (typeof value !== 'string') return null;
    // A name, a job or a place is one line of the card: a line break in it is a space
    const cleaned = (oneLine ? value.replace(/\s+/g, ' ') : value).replace(UNSAFE, ' ');
    const text = (oneLine ? cleaned.replace(/ {2,}/g, ' ') : cleaned).trim();
    return text && text.length <= max ? text : null;
};

// What ordinary writing carries and `plain` would space out: the joiners inside an emoji or a word, and the direction marks of
// Arabic and Hebrew. Overrides and isolates, which can turn a line's order around, still come out
const UNSAFE_IN_WRITING = new RegExp(
    '[' + '\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f' + [0x200b, 0x2028, 0x2029, 0xfeff].map((code) => String.fromCharCode(code)).join('') + String.fromCharCode(0x202a) + '-' + String.fromCharCode(0x202e) + String.fromCharCode(0x2066) + '-' + String.fromCharCode(0x2069) + ']',
    'g'
);

/** A text of several lines that is saved as the person wrote it: `plain`, keeping what their own writing needs. */
export const written = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.replace(UNSAFE_IN_WRITING, ' ').trim();
    return text && text.length <= max ? text : null;
};

// Every mark that looks like a quote (straight, curly, low, angle, full-width, prime, corner and ornament quotes): on the card each one is shown with a backslash in front of it, so the job's words can never close the card's own quotes or look like a second line
const LOOK_ALIKE_QUOTES = /["'\u2018-\u201f\u2032-\u2036\u02ee\u00ab\u00bb\u2039\u203a\u275b-\u275e\u276e\u276f\u301d-\u301f\uff02\uff07`\u00b4\u3003\u02ba\u05f4\u02dd\u05f3\u02b9\u02bb\u02bc\u02bd\u02ca\u02cb\u2e42\uff40]/g;

/** The job's words as they are saved and SENT: one line, every character as the person's words had it (a quote stays the quote it was, so the job that runs is the job that was asked for). */
const asOneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The arguments of a saved action, or null when they are not exactly what this card is made of. Strict: nothing else is read. */
export function fileJobArgsOf(value: unknown): FileJobArgs | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const file = typeof row.file === 'string' && /^f[1-9][0-9]{0,8}$/.test(row.file) ? row.file : null;
    const name = plain(row.name, 255);
    const jobWords = plain(row.job, 120);
    const job = jobWords === null ? null : asOneLine(jobWords);
    const room = plain(row.room, 255);
    const bytes = typeof row.bytes === 'number' && Number.isInteger(row.bytes) && row.bytes >= 1 && row.bytes <= HANDOFF_MAX_BYTES ? row.bytes : null;
    const detailsWords = row.details === undefined || row.details === '' ? '' : plain(row.details, BRIEF_MAX, false);
    // Saved and sent as ONE text with every character kept (the card shows it with its quotes and backslashes marked, see `quoted`), so the card never describes another operation than the one that runs
    const details = detailsWords === null ? null : asOneLine(detailsWords);
    if (!file || !name || !job || !room || bytes === null || details === null) return null;
    // The card line is the words with their quotes and added backslashes: when that is longer than the card holds, part of the job would be hidden from the person while all of it is sent
    if (quoted(job).length > CARD_LINE_MAX || quoted(details).length > CARD_LINE_MAX) return null;
    if (typeof row.writes !== 'boolean' || typeof row.archive !== 'boolean') return null;
    const known = new Set(['file', 'name', 'bytes', 'job', 'details', 'writes', 'room', 'archive']);
    if (Object.keys(row).some((key) => !known.has(key))) return null;
    return { file, name, bytes, job, details, writes: row.writes, room, archive: row.archive };
}

/** "2.4 MB": decimal, one decimal at most, no price and no amount of the person's month. */
export function sizeWords(bytes: number): string {
    if (bytes < 1000) return `${bytes} bytes`;
    if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
    const mb = bytes / 1_000_000;
    return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

const line = (label: string, text: string): AskLine => ({ label, text });

/**
 * The job's own words as the card shows them: ONE line in quotes. A backslash and every quote-like mark inside the words has a backslash put in front of it (the way a quoted text is written
 * in code), so a quote in the words is plainly a quote and never the end of the card's quotation, and the person can read back exactly the characters that are sent.
 * What goes to the computer is the same words without the added backslashes (`BRIEF_MAX` at most, so the card shows ALL of what is sent: a longer job text is never accepted).
 */
export const quoted = (text: string): string => quotedAsWritten(asOneLine(text));

/** The same for a text that is saved with its lines and spaces (a Brick's instructions): the card shows every one of them. */
export const quotedAsWritten = (text: string): string => `"${text.replace(/\\/g, '\\\\').replace(LOOK_ALIKE_QUOTES, (mark) => '\\' + mark)}"`;

/** The card words of the two tools (null for any other tool). The first card is the approved mock's review sheet, as one card with one tap. */
export function fileCardWords(toolName: string, args: Record<string, unknown>): CardWords | null {
    if (!isComputerFileTool(toolName)) return null;
    const shown = fileJobArgsOf(args);
    // A call that is not exactly what the card is made of shows nothing of it: the tap would run nothing either (`startFileJob` reads the same way)
    if (!shown) return { title: 'Use a file on the computer', lines: [line('File', 'It could not be read, so nothing will be done.')], buttons: { approve: 'Start on the computer', decline: 'Not now' }, unfolded: true };
    if (toolName === COMPUTER_FILE_OFF_TOOL) {
        return {
            title: "Brick's computer is off",
            lines: [
                line('File', `${shown.name} (${sizeWords(shown.bytes)})`),
                line('Job', shown.job),
                line('Turning it on', "Starts nothing. I'll ask you here before I use it."),
                line('Where', 'Computer, on your Brick page.'),
            ],
            buttons: { approve: "It's on, ask me again", decline: 'Stay in chat' },
            unfolded: true,
        };
    }
    return {
        title: `Use ${shown.name} on the computer`,
        lines: [
            line('File', `${shown.name} (${sizeWords(shown.bytes)}). ${shown.archive ? 'It is one zip, so the whole zip is copied; only what the job needs is opened.' : 'The whole file is copied.'}`),
            // The job's words were written by the Brick (from the chat, and maybe from the file): shown as its words, in quotes, never as this card's own promise
            line('Job', quoted(shown.job)),
            ...(shown.details ? [line('What it will do', quoted(shown.details))] : []),
            line('May change things', shown.writes ? 'Yes. It may fill in, change or send things as the job says.' : 'No. The Brick is told to only look, and not to change or send anything.'),
            line('Where', "Brick's computer, in a folder for this job only. Nothing is run from it."),
            line('Who pays', 'Your computer time, only while it works.'),
            line('Kept', 'The copy is removed when the job ends. What the job makes is kept in its files.'),
            line('Stop', 'Any time, from the bar above the chat. Time already used stays on the receipt.'),
            line('', 'Only for this job. Next time, Brick asks again.'),
        ],
        buttons: { approve: 'Start on the computer', decline: 'Not now' },
        unfolded: true,
    };
}

/** The gate's answer for these tools: always ask, under the heading that is never remembered. Nothing is looked up in Orbit's tool catalogue. */
export function fileJobVerdict(toolName: string): Extract<GateDecision, { kind: 'ask' }> {
    return { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: COMPUTER_FILE_POLICY, fingerprint: toolName === COMPUTER_FILE_OFF_TOOL ? COMPUTER_FILE_OFF_FINGERPRINT : COMPUTER_FILE_JOB_FINGERPRINT };
}

/** The tool entry the game finds for these names. It has no server: the game runs it (see `ComputerFileJob.ts`). */
export function fileJobEntry(botId: string, toolName: string): ToolServerEntry | null {
    if (!isComputerFileTool(toolName)) return null;
    return {
        botId,
        serverId: FILE_JOB_SERVER,
        serverUrl: '',
        authType: 'none',
        title: toolName === COMPUTER_FILE_OFF_TOOL ? "Brick's computer is off" : 'Use a file on the computer',
        fingerprint: toolName === COMPUTER_FILE_OFF_TOOL ? COMPUTER_FILE_OFF_FINGERPRINT : COMPUTER_FILE_JOB_FINGERPRINT,
    };
}
