/**
 * A saved email (.eml, message/rfc822) read into its headers, its message and the text of the files attached to it.
 *
 * An email attached to an email is opened too (a forwarded mail with its invoices inside), down to MAX_DEPTH. Attached files are
 * read with the same readers as on their own; every one is listed, with the reason beside any that was not read. The text limit
 * is shared so that each file gets a part of it, not only the first ones. Bounded in files, depth and time. The text is the
 * email's own and its files' own, never instructions.
 */
import PostalMime, { type Attachment, type Email } from 'postal-mime';
import TurndownService from 'turndown';
import { allocate, classify, decodeText, extensionOf, KIND_LABEL, type MemberKind } from './ArchiveReader';
import { fileTypeOf } from './fileType';
import { readPdf } from './PdfReader';
import { readPresentation } from './PresentationReader';
import { readSpreadsheet } from './SpreadsheetReader';
import { readWord } from './WordReader';
import { ByteBudget, oneLineName } from './ZipInspector';
import { READ_LIMITS } from './limits';
import { ReadRefusal, type ReadJob, type ReadOutput } from './types';

/** An email inside an email inside an email, and no further. */
const MAX_DEPTH = 3;
/** The most attached files listed and read, at every depth together. */
const MAX_FILES = 50;

/** One block of the answer: an email's own headers and message, or an attached file. */
interface Section {
    title: string;
    /** Set for an attached file: its line in the contents list. */
    number?: number;
    label?: string;
    text?: string;
    /** The whole text's length, when a reader had already cut it. */
    fullChars?: number;
    /** A reader may have omitted content without knowing its size, e.g. rows past a sheet preview. */
    cutByReader?: boolean;
    skipped?: string;
}

interface Walk {
    sections: Section[];
    files: number;
    unlisted: number;
    office: ByteBudget;
    deadline: number;
    maxChars: number;
    sheet?: ReadJob['sheet'];
}

function addresses(list: Email['to']): string {
    return (list ?? []).map((one) => (one.address ? (one.name ? `${one.name} <${one.address}>` : one.address) : one.name)).join(', ');
}

function messageText(email: Email): string {
    const head = [
        ['From', email.from ? addresses([email.from]) : ''],
        ['To', addresses(email.to)],
        ['Cc', addresses(email.cc)],
        ['Date', email.date ?? ''],
        ['Subject', email.subject ?? ''],
    ]
        .filter(([, value]) => value)
        .map(([name, value]) => `${name}: ${value.replace(/\s+/g, ' ')}`);
    // An email written only as HTML has no plain text of its own
    const body = (email.text?.trim() ? email.text : htmlToText(email.html ?? '')).replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return `${head.join('\n')}\n\n${body || '(no message text)'}`;
}

function htmlToText(html: string): string {
    if (!html.trim()) return '';
    const turndown = new TurndownService();
    turndown.remove(['head', 'style', 'script', 'title']);
    return turndown.turndown(html);
}

function parse(bytes: Uint8Array): Promise<Email> {
    // An attached email stays a file of its own, so what it holds is told apart from what the outer one holds
    return PostalMime.parse(bytes, { forceRfc822Attachments: true, attachmentEncoding: 'arraybuffer', maxNestingDepth: 50, maxPartCount: 1000 });
}

/** How an attached file is read, or why it can't be. Its own signature first, then its name, then the type the email gives it. */
function kindOf(name: string, declared: string, bytes: Uint8Array): { kind: MemberKind | 'email' } | { skip: string } {
    const type = fileTypeOf(bytes.subarray(0, 4096), declared, name);
    if (type === 'application/pdf') return { kind: 'pdf' };
    if (extensionOf(name) === 'eml' || declared === 'message/rfc822') return { kind: 'email' };
    const byName = classify({ path: name });
    if ('kind' in byName) return byName;
    if (!extensionOf(name) && type) {
        if (type.includes('wordprocessingml')) return { kind: 'word' };
        if (type.includes('spreadsheetml') || type === 'application/vnd.ms-excel') return { kind: 'sheet' };
        if (type.includes('presentationml')) return { kind: 'slides' };
    }
    if (declared.startsWith('text/')) return { kind: 'text' };
    return { skip: byName.skip.replace('an archive inside the archive, not opened', 'an archive inside an email, not opened (ask for it on its own)') };
}

async function readFile(kind: MemberKind, name: string, bytes: Uint8Array, walk: Walk, section: Section): Promise<void> {
    const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    section.label = KIND_LABEL[kind];
    if (kind === 'text') {
        const text = decodeText(content);
        if (text === null) section.skipped = 'its bytes are not text';
        else if (!text.trim()) section.skipped = 'it is empty';
        else {
            section.text = text.slice(0, walk.maxChars);
            section.fullChars = text.length;
        }
        return;
    }
    const sub: ReadJob = { kind: 'word', mimeType: '', maxChars: walk.maxChars, timeLimitMs: Math.max(1, walk.deadline - Date.now()) };
    const office = new ByteBudget(READ_LIMITS.office.maxTotalBytes, walk.office);
    let out: ReadOutput;
    if (kind === 'word') out = await readWord(content, { ...sub, kind: 'word', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, office);
    else if (kind === 'sheet') out = await readSpreadsheet(content, { ...sub, kind: 'spreadsheet', sheet: walk.sheet, mimeType: extensionOf(name) === 'xls' ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, office);
    else if (kind === 'slides') out = await readPresentation(content, { ...sub, kind: 'presentation', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }, walk.office);
    else out = await readPdf(content, { ...sub, kind: 'pdf', mimeType: 'application/pdf' });
    if (out.noText) section.skipped = 'it has no text that could be extracted (likely a scan or a picture)';
    else if (out.outcome === 'timeout') section.skipped = 'the time limit was reached while reading it';
    else if (out.outcome || !out.text) section.skipped = 'it could not be read (damaged, locked, or not what its name says)';
    else {
        section.text = out.text;
        section.fullChars = out.totalChars ?? out.text.length;
        section.cutByReader = out.truncated;
    }
}

async function walkEmail(email: Email, path: string, depth: number, walk: Walk): Promise<void> {
    walk.sections.push({ title: path ? `${path} (the message)` : 'The email', text: messageText(email) });
    // A picture the message shows inside itself (a logo in a signature) is not a file someone attached
    const attached = email.attachments.filter((one: Attachment) => !(one.mimeType.startsWith('image/') && (one.related || (one.disposition === 'inline' && one.contentId))));
    for (const attachment of attached) {
        if (walk.files >= MAX_FILES) {
            walk.unlisted++;
            continue;
        }
        const bytes = new Uint8Array(attachment.content as ArrayBuffer);
        const declared = attachment.mimeType.toLowerCase();
        const name = oneLineName(attachment.filename || (declared === 'message/rfc822' ? 'attached email.eml' : 'unnamed file'));
        const full = path ? `${path} › ${name}` : name;
        const section: Section = { title: full, number: ++walk.files };
        walk.sections.push(section);
        const what = kindOf(attachment.filename ? name : '', declared, bytes);
        if ('skip' in what) {
            section.skipped = what.skip;
            continue;
        }
        if (Date.now() > walk.deadline) {
            section.skipped = 'the time limit was reached before this file';
            continue;
        }
        try {
            if (what.kind === 'email') {
                section.label = 'email';
                if (depth >= MAX_DEPTH) section.skipped = 'an email nested too deep, not opened';
                else {
                    const inner = await parse(bytes);
                    section.text = '';
                    await walkEmail(inner, full, depth + 1, walk);
                }
            } else await readFile(what.kind, name, bytes, walk, section);
        } catch (error) {
            // The reader itself failing is not this file's fault: the whole read says so, where operators see it
            if (error instanceof ReadRefusal && error.outcome === 'crashed') throw error;
            section.skipped = error instanceof ReadRefusal && error.outcome === 'timeout' ? 'the time limit was reached while reading it' : 'it could not be read (damaged, too large, or not what its name says)';
        }
    }
}

export async function readEmail(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const walk: Walk = {
        sections: [],
        files: 0,
        unlisted: 0,
        office: new ByteBudget(READ_LIMITS.office.maxTotalBytes),
        deadline: Date.now() + job.timeLimitMs,
        maxChars: job.maxChars,
        sheet: job.sheet,
    };
    let email: Email;
    try {
        email = await parse(bytes);
    } catch {
        return { type: 'document', text: "[Couldn't read this email: it is damaged, or not an email]", summary: 'Failed to parse email', outcome: 'invalid' };
    }
    if (!email.headers.length || (!email.from && !email.subject && !email.date && !email.attachments.length)) {
        return { type: 'document', text: "[Couldn't read this email: it is damaged, or not an email]", summary: 'Failed to parse email', outcome: 'invalid' };
    }
    await walkEmail(email, '', 1, walk);

    const files = walk.sections.filter((section) => section.number !== undefined);
    const read = files.filter((section) => section.skipped === undefined);
    const contents = files.map((section) =>
        section.skipped !== undefined
            ? `[${section.number}] ${section.title} — not read: ${section.skipped}`
            : `[${section.number}] ${section.title} — read (${section.label})`
    );
    if (walk.unlisted) contents.push(`(${walk.unlisted} more attached files are past the ${MAX_FILES}-file limit and were not read)`);
    const header = [
        files.length
            ? `Email with ${files.length + walk.unlisted} attached ${files.length + walk.unlisted === 1 ? 'file' : 'files'}; ${read.length} read, ${files.length - read.length + walk.unlisted} not.`
            : 'Email with no attached files.',
        ...(contents.length ? ['Attached files:', ...contents] : []),
    ].join('\n');

    const bodies = walk.sections.filter((section) => section.text);
    const room = job.maxChars - header.length - bodies.reduce((sum, section) => sum + section.title.length + 12, 0);
    const shares = allocate(bodies.map((section) => section.text!.length), room);
    let cut = bodies.some((section) => section.cutByReader);
    const blocks = bodies.map((section, index) => {
        const whole = Math.max(section.fullChars ?? 0, section.text!.length);
        const kept = section.text!.slice(0, shares[index]);
        const note = kept.length < whole ? `\n[cut: the first ${kept.length} of ${whole} characters]` : '';
        if (note) cut = true;
        return `--- ${section.number !== undefined ? `[${section.number}] ` : ''}${section.title} ---\n${kept}${note}`;
    });
    const all = [header, ...blocks].join('\n\n');
    return {
        type: 'document',
        text: all.slice(0, job.maxChars),
        summary: `Email (${files.length + walk.unlisted} attached, ${read.length} read)${cut ? ', truncated' : ''}`,
        truncated: cut || all.length > job.maxChars,
    };
}
