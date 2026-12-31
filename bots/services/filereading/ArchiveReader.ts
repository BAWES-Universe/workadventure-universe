/**
 * A ZIP archive read into a contents list and the text of the files in it that can be read here.
 *
 * What it gives, in this order: a plain statement of what was found, what was extracted and what was not; a list of every entry
 * (in the archive's order, numbered, with a reason beside each one that was not read and the place in the text where each one that
 * was read begins); then the text of those files, each under a numbered heading. The text is the file's own, never instructions.
 *
 * Bounds (READ_LIMITS.zip): one level (an archive inside an archive is listed and never opened), at most 1,000 entries, 5 MiB for
 * a file unpacked and 50 MiB for the whole archive, with what an Office file or a PDF inside unpacks to counted in the same
 * 50 MiB. The two sizes are Orbit's Limits page to change (they come with the job). Every bound is checked on the bytes really
 * unpacked, never on the sizes the archive states. A file is read only as far as the bounds allow: the first one to be reached
 * ends the reading and the text says which, and the files left out for size are named at its start, each with its own size and
 * the limit it passed. A PDF that doesn't fit is the exception: it takes nothing from the total, so it is left out alone.
 */
import { readPdf } from './PdfReader';
import { meterPdf } from './PdfSize';
import { readPresentation } from './PresentationReader';
import { readSpreadsheet } from './SpreadsheetReader';
import { readWord } from './WordReader';
import {
    ByteBudget,
    listEntries,
    oneLineName,
    openZip,
    readEntryBytes,
    type ZipEntryInfo,
} from './ZipInspector';
import { READ_LIMITS } from './limits';
import { ReadRefusal, type ReadJob, type ReadOutcome, type ReadOutput } from './types';

const LABEL = 'ZIP file';

function refused(reason: string, summary: string, outcome: ReadOutcome): ReadOutput {
    return { type: 'document', text: `[Couldn't read this ${LABEL}: ${reason}]`, summary, outcome };
}

export type MemberKind = 'text' | 'word' | 'sheet' | 'slides' | 'pdf';

/** The most files left out for size that the opening lines name; the contents list gives the rest. */
const NAMED_OVER_SIZE = 20;

const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'log', 'yaml', 'yml', 'ini', 'cfg', 'conf', 'srt', 'vtt', 'tex', 'rst']);
const ARCHIVE_EXT = new Set(['zip', 'jar', 'war', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar', 'cab', 'iso', 'lz', 'zst', 'z']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'tif', 'tiff', 'avif', 'ico']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'weba']);
const VIDEO_EXT = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'ogv']);

export function extensionOf(path: string): string {
    const base = path.slice(path.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** What a file inside is, by its name: how to read it, or why it can't be read here. */
export function classify(info: Pick<ZipEntryInfo, 'path'>): { kind: MemberKind } | { skip: string } {
    const ext = extensionOf(info.path);
    if (TEXT_EXT.has(ext)) return { kind: 'text' };
    if (ext === 'docx' || ext === 'docm') return { kind: 'word' };
    if (ext === 'xlsx' || ext === 'xlsm' || ext === 'xls') return { kind: 'sheet' };
    if (ext === 'pptx' || ext === 'ppsx') return { kind: 'slides' };
    if (ext === 'pdf') return { kind: 'pdf' };
    if (ext === 'doc') return { skip: 'old .doc format, not supported (ask for .docx or PDF)' };
    if (ext === 'ppt') return { skip: 'old .ppt format, not supported (ask for .pptx or PDF)' };
    if (ARCHIVE_EXT.has(ext)) return { skip: 'an archive inside the archive, not opened' };
    if (IMAGE_EXT.has(ext)) return { skip: 'a picture, not text' };
    if (AUDIO_EXT.has(ext)) return { skip: 'audio, not text' };
    if (VIDEO_EXT.has(ext)) return { skip: 'video, not text' };
    return { skip: ext ? `a .${oneLineName(ext.slice(0, 12))} file, a type that is not read here` : 'a file with no type, not read here' };
}

/** The text of a file that is plain text, or null when its bytes are not text. */
export function decodeText(bytes: Buffer): string | null {
    if (bytes.length === 0) return '';
    const probe = bytes.subarray(0, 8192);
    let encoding: 'utf-8' | 'utf-16le' | 'utf-16be' = 'utf-8';
    let start = 0;
    if (probe[0] === 0xff && probe[1] === 0xfe) {
        encoding = 'utf-16le';
        start = 2;
    } else if (probe[0] === 0xfe && probe[1] === 0xff) {
        encoding = 'utf-16be';
        start = 2;
    } else if (probe[0] === 0xef && probe[1] === 0xbb && probe[2] === 0xbf) {
        start = 3;
    } else if (probe.includes(0)) {
        return null;
    }
    return new TextDecoder(encoding, { fatal: false }).decode(bytes.subarray(start));
}

interface Member {
    info: ZipEntryInfo;
    /** Why it was not read, when it was not. */
    skipped?: string;
    /** It was left out because of a size limit. */
    overSize?: boolean;
    /** That limit, when it is one of the two ZIP sizes. */
    limit?: string;
    kind?: MemberKind;
    /** The label of what it is, for a file that was read. */
    label?: string;
    /** Its extracted text, before the text limit's share is cut. */
    text?: string;
    /** The length of the whole file's text, when the reader knows it (the text above may be only part of it). */
    fullChars?: number;
    /** Whether the reader itself had cut the text. */
    cutByReader?: boolean;
    /** The characters of it that stay in the text, and the place they start, once laid out. */
    shown?: number;
    start?: number;
}

export const KIND_LABEL: Record<MemberKind, string> = { text: 'text', word: 'Word', sheet: 'spreadsheet', slides: 'PowerPoint', pdf: 'PDF' };

/** Water-filling: every file gets what it needs when the share allows, and the big ones split what the small ones leave. */
export function allocate(needs: number[], budget: number): number[] {
    const result = needs.map(() => 0);
    let remaining = Math.max(0, budget);
    const order = needs.map((need, index) => ({ need, index })).sort((a, b) => a.need - b.need);
    for (let i = 0; i < order.length; i++) {
        const share = Math.floor(remaining / (order.length - i));
        const give = Math.min(order[i].need, share);
        result[order[i].index] = give;
        remaining -= give;
    }
    return result;
}

function chars(n: number): string {
    return n.toLocaleString('en-US');
}

/** A size in the units Orbit's Limits page uses; rounded up, so a file over a limit never reads as equal to it. */
function fileSize(bytes: number): string {
    const MiB = 1024 * 1024;
    if (bytes >= MiB) return `${Math.ceil((bytes / MiB) * 10) / 10} MB`;
    return bytes >= 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${bytes} bytes`;
}

/** Left out for size: its line says how big it is and what it passed, so it is never taken for a file that isn't there. */
function leaveOut(member: Member, why: string, limit?: string): void {
    member.overSize = true;
    member.limit = limit;
    member.skipped = `it is ${fileSize(member.info.declaredSize)}${why}`;
}

function indexLine(member: Member, total: number, withStart: boolean): string {
    const { info } = member;
    const head = `[${info.ordinal}] ${info.name}`;
    if (info.directory) return `${head} — folder`;
    if (member.skipped) return `${head} — not read: ${member.skipped}`;
    const length = member.fullChars ?? member.text?.length ?? 0;
    const shown = member.shown ?? 0;
    const cut = shown < length ? `; first ${chars(shown)} kept` : '';
    const at = member.start === undefined ? (withStart ? ' · none of it fits in the text limit, so it is not in this text' : '') : ` · starts at character ${chars(member.start)}`;
    return `${head} — extracted (${member.label}, ${chars(length)} chars${cut})${at}`;
}

/** The archive's ordinary entries are a file's own; folders only count. */
export async function readArchive(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const maxChars = job.maxChars;
    const limits = { ...READ_LIMITS.zip, ...job.zip };
    const deadline = Date.now() + job.timeLimitMs;
    if (bytes.length === 0) return refused('the file is empty', 'ZIP (empty)', 'invalid');
    if (!(bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        return refused('it is not a valid ZIP file', 'Not a valid ZIP file', 'invalid');
    }
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let zip;
    try {
        zip = await openZip(data);
    } catch (error: any) {
        // A password on the whole archive, or damage: the file can't be listed
        return refused(`it could not be opened (${String(error?.message || 'damaged').slice(0, 120)})`, 'ZIP could not be opened', 'invalid');
    }
    try {
        const listing = await listEntries(zip, { maxEntries: limits.maxEntries, deadline });
        const budget = new ByteBudget(limits.maxTotalBytes);
        const oneFile = fileSize(limits.maxMemberBytes);
        const wholeZip = fileSize(limits.maxTotalBytes);
        const pastWhole = `, and reading it would go past the ${wholeZip} limit for the whole ZIP`;
        const members: Member[] = [];
        // The same name twice stays two entries: the second is told apart by its number
        const seen = new Map<string, number>();
        let stopped: string | null = null;
        let stoppedForSize = false;
        let retained = 0;
        // More text than this can never be kept, so the reading stops short of it rather than hold it all
        const retainCap = Math.max(maxChars * 3, 200_000);
        for (const info of listing.entries) {
            const count = (seen.get(info.name.toLowerCase()) ?? 0) + 1;
            seen.set(info.name.toLowerCase(), count);
            if (count > 1) info.name = oneLineName(`${info.name} (${count})`);
            const member: Member = { info };
            members.push(member);
            if (info.directory) continue;
            if (info.unsafePath) {
                member.skipped = 'its name points outside the archive, so it is not opened';
                continue;
            }
            if (info.symlink) {
                member.skipped = 'a link to another file, not followed';
                continue;
            }
            if (info.encrypted) {
                member.skipped = 'password-protected (ask for an unlocked copy)';
                continue;
            }
            if (info.oddMethod) {
                member.skipped = 'packed in a way that is not supported here';
                continue;
            }
            const what = classify(info);
            if ('skip' in what) {
                member.skipped = what.skip;
                continue;
            }
            if (stopped) {
                if (stoppedForSize) leaveOut(member, `; the ${wholeZip} limit for the whole ZIP was reached before this file`, `${wholeZip} for the whole ZIP`);
                else member.skipped = stopped;
                continue;
            }
            if (info.declaredSize > limits.maxMemberBytes) {
                leaveOut(member, `, over the ${oneFile} limit for one file inside a ZIP`, `${oneFile} for one file`);
                continue;
            }
            if (retained >= retainCap) {
                stopped = 'not read: the text limit was reached before this file';
                member.skipped = 'the text limit was reached before this file';
                continue;
            }
            if (Date.now() > deadline) {
                stopped = 'the time limit was reached before this file';
                member.skipped = stopped;
                continue;
            }
            // A PDF's bytes and what it unpacks to are held aside, and count only if it fits: one left out for size takes nothing
            const taken = what.kind === 'pdf' ? new ByteBudget(budget.remaining) : budget;
            try {
                const content = await readEntryBytes(zip, info.entry, { maxEntryBytes: limits.maxMemberBytes, deadline }, taken);
                // A member that came in on its last in-budget chunk can end after the deadline: no reader is started for it then (text members stay on their path)
                if (what.kind !== 'text' && Date.now() > deadline) {
                    stopped = 'the time limit was reached before this file';
                    member.skipped = stopped;
                    continue;
                }
                // A Word file or a workbook inside an archive is counted against its own limit too, as it would be on its own, and its bytes still count toward the archive's total
                const officeBudget = new ByteBudget(READ_LIMITS.office.maxTotalBytes, budget);
                const sub: ReadJob = { kind: 'word', mimeType: '', maxChars: Math.min(maxChars, 1_000_000), timeLimitMs: Math.max(1, deadline - Date.now()) };
                let out: ReadOutput | null = null;
                if (what.kind === 'text') {
                    const text = decodeText(content);
                    if (text === null) {
                        member.skipped = 'its bytes are not text';
                        continue;
                    }
                    const kept = text.slice(0, sub.maxChars);
                    out = { type: 'document', text: kept, summary: '', truncated: text.length > kept.length, totalChars: text.length };
                } else if (what.kind === 'word') {
                    out = await readWord(content, { ...sub, kind: 'word', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, officeBudget);
                } else if (what.kind === 'sheet') {
                    out = await readSpreadsheet(content, { ...sub, kind: 'spreadsheet', sheet: job.sheet, mimeType: extensionOf(info.path) === 'xls' ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, officeBudget);
                } else if (what.kind === 'slides') {
                    out = await readPresentation(content, { ...sub, kind: 'presentation', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }, budget);
                } else {
                    // What the PDF unpacks to counts in the archive's total, as an Office file's parts do
                    out = await meterPdf(taken, () => readPdf(content, { ...sub, kind: 'pdf', mimeType: 'application/pdf' }));
                }
                // Only what a reader says about itself (an outcome, or `noText`) tells that it failed: the words of a file are the file's own, and a
                // text that happens to start like a diagnostic ("[Failed to connect]" as a first paragraph) is still text
                const failed = what.kind === 'text' ? !out.text : Boolean(out.outcome) || out.noText === true || !out.text;
                if (failed) {
                    if (what.kind === 'text') member.skipped = 'it is empty';
                    else if (out.outcome === 'timeout') member.skipped = 'the time limit was reached while reading it';
                    else if (out.outcome === 'unsupported' || out.outcome === 'safety_limit') member.skipped = (out.text ?? '').replace(/^\[Couldn't read this [^:]*: /, '').replace(/\]$/, '').slice(0, 200);
                    else member.skipped = out.text && !out.outcome ? 'it has no text that could be extracted' : 'it could not be read (damaged, or not what its name says)';
                    if (out.outcome === 'safety_limit') {
                        if (budget.remaining === 0) leaveOut(member, pastWhole, `${wholeZip} for the whole ZIP`);
                        else leaveOut(member, `; ${member.skipped}`);
                    }
                    // The bound that ended this file ends the reading when it is the whole archive's: its time, or its total
                    if (out.outcome === 'timeout' || Date.now() > deadline) stopped = 'the time limit was reached before this file';
                    else if (out.outcome === 'safety_limit' && budget.remaining === 0) {
                        stopped = 'the limit for the whole archive was reached before this file';
                        stoppedForSize = true;
                    }
                    continue;
                }
                member.kind = what.kind;
                member.label = KIND_LABEL[what.kind];
                member.text = out.text;
                member.fullChars = out.totalChars ?? out.text.length;
                member.cutByReader = out.truncated === true;
                retained += out.text.length;
            } catch (error) {
                // The reader itself failing is not this file's fault: the whole read says so, where operators see it
                if (error instanceof ReadRefusal && error.outcome === 'crashed') throw error;
                if (error instanceof ReadRefusal && (error.outcome === 'safety_limit' || error.outcome === 'timeout')) {
                    if (error.outcome === 'timeout') member.skipped = 'the time limit was reached while reading it';
                    // (a text file or a PDF is only ever stopped by the archive's total; another reader can have a bound of its own)
                    else if (what.kind === 'text' || what.kind === 'pdf' || budget.remaining === 0) leaveOut(member, pastWhole, `${wholeZip} for the whole ZIP`);
                    else leaveOut(member, `; ${error.message}`);
                    // The bound that ended this file ends the reading when it is the archive's whole budget
                    if (budget.remaining === 0) {
                        stopped = 'the limit for the whole archive was reached before this file';
                        stoppedForSize = true;
                    }
                } else if (/too (many|few) bytes/i.test(String((error as Error)?.message ?? ''))) {
                    // The unpacking library's own words for it; what the file holds does not match what its header says
                    member.skipped = 'its header gives a size it does not have, so it is not trusted';
                } else {
                    member.skipped = 'it could not be read (damaged, or not what its name says)';
                }
            } finally {
                // (a damaged PDF is not one left out for size: what was read of it counts, as any file's does)
                if (taken !== budget && !member.overSize) budget.charge(taken.spent);
            }
        }

        // What the text limit leaves for the files' own words after the list
        const read = members.filter((member) => member.text !== undefined);
        const fileCount = listing.total - members.filter((m) => m.info.directory).length;
        const folderCount = members.filter((m) => m.info.directory).length;
        const header = (): string => {
            const lines = [
                `ZIP archive: ${chars(listing.total)} ${listing.total === 1 ? 'entry' : 'entries'} found${folderCount ? ` (${chars(fileCount)} files, ${chars(folderCount)} folders${listing.more ? ' in the part listed' : ''})` : ''}. Text extracted from ${read.length} of them; ${members.filter((m) => !m.info.directory && m.skipped).length} could not be read here${listing.more ? `; ${chars(listing.total - listing.entries.length)} more entries ${listing.stoppedBy === 'time' ? 'were not listed or read because the time limit was reached' : `are past the ${chars(limits.maxEntries)}-entry limit and were not listed or read`}` : ''}.`,
                'Found and extracted are not the same as reviewed: nothing in this list shows that any file was reviewed. Each file below is numbered; open_file with the character number given reads from where its text begins. The character numbers are for THIS text only: when the reply is shorter than the kept file, read the kept contents list first (open_file from the start of the kept file) and use the numbers in that list.',
            ];
            const overSize = members.filter((m) => m.overSize);
            if (overSize.length) {
                const named = overSize
                    .slice(0, NAMED_OVER_SIZE)
                    .map((m) => `[${m.info.ordinal}] ${m.info.name} (${fileSize(m.info.declaredSize)}${m.limit ? `; limit ${m.limit}` : ''})`)
                    .join(', ');
                const rest = overSize.length > NAMED_OVER_SIZE ? `, and ${chars(overSize.length - NAMED_OVER_SIZE)} more (see the list)` : '';
                lines.push(`Skipped because of the ZIP size limit: ${named}${rest}. These files are in the ZIP, only too large to read here: tell the person the name, size and limit of each one not read.`);
            }
            return lines.join('\n');
        };

        // Lay out: the list takes at most its share, the files' text shares what is left, offsets are those of the final text
        const indexBudget = Math.floor(maxChars * limits.indexShare);
        let text = '';
        let shownMembers: Member[] = [];
        let listed = members.length;
        const headingOf = (member: Member): string => `=== [${member.info.ordinal}/${listing.total}] ${member.info.name} (${member.label}) ===`;
        // What a file's own heading and its separators take is taken off its share, whatever the name's length
        const overhead = (member: Member): number => headingOf(member).length + 3;
        // A file's kept length only ever goes down from round to round, so the places in the list settle instead of swinging between two.
        // The first round (a list without places, shorter, so more room) only sizes the list: it sets no ceiling, or a file squeezed there by one the later rounds drop would stay squeezed
        const ceiling = new Map<Member, number>();
        const build = (starts: boolean): { text: string; sections: number } => {
            const lines: string[] = [];
            let used = 0;
            let count = 0;
            for (const member of members) {
                const line = indexLine(member, members.length, starts);
                if (used + line.length + 1 > indexBudget && count > 0) break;
                lines.push(line);
                used += line.length + 1;
                count += 1;
            }
            listed = count;
            const more = members.length > count ? `\n… and ${chars(members.length - count)} more entries not listed here (the list is limited to its share of the text)` : '';
            const top = `${header()}\n\nContents:\n${lines.join('\n')}${more}`;
            const room = Math.max(0, maxChars - top.length - 2);
            // Only files whose heading and at least one character of body fit are given a share (in the archive's order): sharing the room among all of
            // them would leave every body empty when each heading alone costs more than an equal share. A file whose heading does not fit is passed over,
            // and a later one whose heading is cheaper still gets its share
            const fitting: number[] = [];
            let minimum = 0;
            read.forEach((member, i) => {
                const least = overhead(member) + Math.min(1, member.text?.length ?? 0);
                if (minimum + least > room) return;
                minimum += least;
                fitting.push(i);
            });
            // Each admitted file keeps the heading and the one body character the gate counted; only what is left of the room is shared, by what is left of each body
            const least = fitting.map((i) => overhead(read[i]) + Math.min(1, read[i].text?.length ?? 0));
            const extra = allocate(fitting.map((i) => (read[i].text?.length ?? 0) - Math.min(1, read[i].text?.length ?? 0)), room - minimum);
            const gives = least.map((floor, k) => floor + extra[k]);
            const shown = read.map(() => 0);
            fitting.forEach((i, k) => {
                shown[i] = Math.max(0, gives[k] - overhead(read[i]));
            });
            const parts = [top];
            let length = top.length;
            shownMembers = [];
            read.forEach((member, i) => {
                member.shown = Math.min(member.text!.length, shown[i], ceiling.get(member) ?? Number.POSITIVE_INFINITY);
                if (starts) ceiling.set(member, member.shown);
                if (member.shown <= 0 && member.text!.length > 0) {
                    member.start = undefined;
                    return;
                }
                const heading = headingOf(member);
                length += 2;
                member.start = length + heading.length + 1;
                const body = member.text!.slice(0, member.shown);
                parts.push(`${heading}\n${body}`);
                length += heading.length + 1 + body.length;
                shownMembers.push(member);
            });
            return { text: parts.join('\n\n'), sections: shownMembers.length };
        };
        // The places in the list depend on the list's own length: lay out until they hold still
        let built = build(false);
        for (let round = 0; round < 60; round++) {
            const again = build(true);
            const same = again.text === built.text;
            built = again;
            if (same) break;
        }
        text = built.text;
        const unlistedOrCut =
            listing.more ||
            listed < members.length ||
            read.some((member) => (member.shown ?? 0) < (member.fullChars ?? member.text?.length ?? 0) || member.cutByReader) ||
            members.some((member) => !member.info.directory && member.skipped !== undefined);
        const skippedCount = members.filter((m) => !m.info.directory && m.skipped).length;
        return {
            type: 'document',
            text: text.length > maxChars ? text.slice(0, maxChars) : text,
            summary: `ZIP archive (${chars(listing.total)} entries found; text extracted from ${read.length}${skippedCount ? `, ${skippedCount} not readable here` : ''}${unlistedOrCut ? '; the text is partial' : ''}; none reviewed yet)`,
            truncated: unlistedOrCut,
            metadata: { entryCount: listing.total, entriesRead: read.length },
        };
    } catch (error: any) {
        if (error instanceof ReadRefusal) return refused(error.message, 'ZIP could not be read safely', error.outcome);
        return refused(String(error?.message || 'Unknown error').slice(0, 200), 'Failed to read ZIP', 'invalid');
    } finally {
        zip.close();
    }
}
