/**
 * The card that asks before a Brick reads a file of its computer that mentions a password or key (Khalid, 26 Dec, mock "A file that mentions a password"): one card
 * for every such file one answer met, "Read it" / "Not now".
 *
 * It is an ordinary approval card (`ToolApprovals`): Orbit keeps the saved action with the exact files that were shown, each with the fingerprint it had then, one tap
 * wins, and writing anything else closes it. Nothing is read by the tap itself: it lets the reply that follows open those files, once, and only while each still holds
 * what it held (Orbit checks the fingerprint). Lines that look like a password stay hidden after the yes. The words a file holds never raise, answer or change a card.
 */
import type { AskLine, CardWords } from './ApprovalCard';
import { FILE_JOB_SERVER } from './ComputerFileCard';
import type { ToolServerEntry } from './MCPConnector';
import type { GateDecision } from './ToolGate';

/** The saved action of the card. */
export const READ_CLOSED_TOOL = 'read_computer_files_that_mention_a_password';
export const READ_CLOSED_FINGERPRINT = 'universe-computer-read-closed-v1';
export const READ_CLOSED_POLICY = 1;

/** The most files one answer asks about, and one yes opens. Orbit keeps the same number. */
export const CLOSED_FILES_MAX = 40;
/** The files the card names before "and N more". */
const NAMED = 3;
const NAME_MAX = 80;

/** A file as it was when it was left closed: where it is, and the fingerprint of what was in it. */
export interface ClosedFile {
    path: string;
    sha256: string;
}

/** Whether a saved action or a call is this card: the name AND the server are ours (an App's tool of the same name is that App's). */
export const isReadClosedAction = (toolName: string, serverId: string | null | undefined): boolean => serverId === FILE_JOB_SERVER && toolName === READ_CLOSED_TOOL;

const PATH_BAD = /[\u0000-\u001f\u007f]/;

/** The closed files of a value from Orbit or from a saved action: each checked, one for each path (the newest), at most the card's number. */
export function closedFilesOf(value: unknown): ClosedFile[] {
    const found = new Map<string, string>();
    for (const one of Array.isArray(value) ? value : []) {
        const { path, sha256 } = (one && typeof one === 'object' ? one : {}) as { path?: unknown; sha256?: unknown };
        if (typeof path !== 'string' || !path || path.length > 300 || PATH_BAD.test(path) || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) continue;
        if (!found.has(path) && found.size >= CLOSED_FILES_MAX) continue;
        found.set(path, sha256);
    }
    return [...found].map(([path, sha256]) => ({ path, sha256 }));
}

/** A name off the computer as a card or a system line may hold it: one line, no hidden or direction characters, and short. */
export function plainName(value: string): string {
    const clean = value
        .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const letters = Array.from(clean);
    return letters.length > NAME_MAX ? `${letters.slice(0, NAME_MAX - 1).join('')}…` : clean;
}

/** Each file by its own name, or by where it is when two of them are called the same. */
export function shownNames(files: ReadonlyArray<ClosedFile>): string[] {
    const bases = files.map((file) => file.path.slice(file.path.lastIndexOf('/') + 1));
    return files.map((file, at) => plainName(bases.indexOf(bases[at]) === bases.lastIndexOf(bases[at]) ? bases[at] : file.path));
}

/** Only the names already shown on the card travel to the game for translation. */
export function readClosedSummary(args: Record<string, unknown>) {
    const files = closedFilesOf(args.files);
    return { count: files.length, names: shownNames(files).slice(0, NAMED) };
}

export function readClosedWords(args: Record<string, unknown>): CardWords {
    const files = closedFilesOf(args.files);
    const one = files.length === 1;
    const names = shownNames(files);
    const list: AskLine[] = one ? [] : names.slice(0, NAMED).map((name) => ({ text: `• ${name}` }));
    if (files.length > NAMED) list.push({ text: `• and ${files.length - NAMED} more` });
    return {
        title: one ? `Read ${names[0]}?` : `Read these ${files.length} files?`,
        lines: [...list, { text: `${one ? 'It mentions' : 'They mention'} a password or key. I'll hide those lines, but if I miss one, it would show in this chat.` }],
        buttons: { approve: one ? 'Read it' : 'Read them', decline: 'Not now' },
        unfolded: true,
        // As the approved card: no "Asks every time" line under its title (it does ask every time: nothing here is ever remembered)
        quiet: true,
    };
}

/** The gate's answer for it: always ask, under the heading that is never remembered. */
export function readClosedVerdict(): Extract<GateDecision, { kind: 'ask' }> {
    return { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: READ_CLOSED_POLICY, fingerprint: READ_CLOSED_FINGERPRINT };
}

/** The tool entry the game finds for the saved action. It has no server: the game runs it. */
export function readClosedEntry(botId: string): ToolServerEntry {
    return { botId, serverId: FILE_JOB_SERVER, serverUrl: '', authType: 'none', title: 'Read files on the computer', fingerprint: READ_CLOSED_FINGERPRINT };
}

/** A path off the computer as one quoted string that loses nothing: what the Brick reads back must be the very path they said yes to. Nothing in it can close the quotes or start a line. */
const exactPath = (path: string): string => JSON.stringify(path).replace(/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The line from the system the reply after a tap is made from. Names off the computer are quoted as names. */
export function readClosedNote(files: ReadonlyArray<ClosedFile>, yes: boolean): string {
    const named = files.map((file) => exactPath(file.path)).join(', ');
    if (!yes) {
        return (
            `[They tapped "Not now" on your card about reading ${named}. Do not read those files.] ` +
            `Answer what they asked before the card from your other files and your records, say in your own words that you left ${files.length === 1 ? 'that file' : `those ${files.length} files`} closed, ` +
            'and that they can ask again if they want you to read them.'
        );
    }
    return (
        `[They tapped yes on your card: for this one answer you may read ${named}.] ` +
        'Read what you need of them now with look_at_computer (view "read", the path exactly as the quoted string here gives it) and answer what they asked before the card, briefly. Lines with passwords or keys stay hidden: never guess them. ' +
        'If the computer is asleep or did not answer, say so in your own words: you could not read it, and they can ask again while it is working. ' +
        'If a file changed since they said yes, it stays closed and you are asking them again on a new card: say so.'
    );
}
