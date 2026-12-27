/**
 * A Word file (.docx) read into text that keeps what a person reads: the words in their order, paragraphs, lists and tables,
 * and each link's address written after its words, as plain text. Nothing here opens an address, and no HTML reaches the chat.
 *
 * The old .doc format can't be read (mammoth reads .docx only): the file says so plainly and asks for a .docx or a PDF.
 */
import { withLink } from './LinkText';
import { ByteBudget, meterOfficeFile } from './ZipInspector';
import { READ_LIMITS } from './limits';
import { ReadRefusal, type ReadJob, type ReadOutcome, type ReadOutput } from './types';

const LABEL = 'Word file';

function refused(reason: string, summary: string, outcome: ReadOutcome): ReadOutput {
    return { type: 'document', text: `[Couldn't read this ${LABEL}: ${reason}]`, summary, outcome };
}

function isOle(bytes: Uint8Array): boolean {
    return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

function isZip(bytes: Uint8Array): boolean {
    // Anything that starts with PK is checked as a ZIP: the libraries accept more kinds of start than a normal one
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            try {
                return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
            } catch {
                return '';
            }
        }
        return ENTITIES[body.toLowerCase()] ?? match;
    });
}

function attribute(attrs: string, name: string): string | undefined {
    const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(attrs);
    return match ? decodeEntities(match[2] ?? match[3] ?? '') : undefined;
}

/**
 * The text of the HTML mammoth makes from a document. The HTML is only ever mammoth's own: a small, fixed set of tags with
 * their text already escaped. It is turned into text here, one tag at a time, and never rendered or run.
 */
export function wordHtmlToText(html: string): string {
    const out: string[] = [];
    // The text of the open link, and where it began in `out`
    let link: { target: string | undefined; start: number } | null = null;
    // Open lists: ordered ones count their items
    const lists: Array<{ ordered: boolean; n: number }> = [];
    let cellsInRow = 0;
    let rowOpen = false;
    // A table inside a cell has rows of its own: the outer row's state is kept while it is open and comes back when its row closes
    const rowStack: Array<{ cellsInRow: number; rowOpen: boolean }> = [];
    let separator = '';
    // Inside a table cell a paragraph does not start a new line (that would split the row), and none starts at the cell's first word
    let inCell = false;
    let cellStart = false;

    const startBlock = (gap: string) => {
        if (inCell) {
            if (!cellStart && out.length > 0 && !separator) separator = ' / ';
            return;
        }
        // A gap (a blank line, a line break) goes before the next text, once, and never at the very start
        if (out.length === 0) return;
        if (gap.length > separator.length) separator = gap;
    };
    const write = (text: string) => {
        if (!text) return;
        if (separator && out.length > 0) {
            out.push(separator);
        }
        separator = '';
        out.push(text);
        cellStart = false;
    };

    const tag = /<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/gi;
    let match: RegExpExecArray | null;
    while ((match = tag.exec(html)) !== null) {
        if (match[4] !== undefined) {
            const text = decodeEntities(match[4]).replace(/\s+/g, ' ');
            if (text.trim() || (out.length > 0 && !separator)) write(separator ? text.replace(/^ /, '') : text);
            continue;
        }
        const closing = match[1] === '/';
        const name = match[2].toLowerCase();
        const attrs = match[3] ?? '';
        switch (name) {
            case 'p':
            case 'h1':
            case 'h2':
            case 'h3':
            case 'h4':
            case 'h5':
            case 'h6':
                // In a table cell only a paragraph that opens after words makes a break (and only a small one)
                if (closing && inCell) break;
                startBlock(lists.length > 0 ? '\n' : '\n\n');
                break;
            case 'br':
                startBlock('\n');
                break;
            case 'ul':
            case 'ol':
                if (closing) {
                    lists.pop();
                    startBlock('\n\n');
                } else {
                    startBlock(lists.length > 0 ? '\n' : '\n\n');
                    lists.push({ ordered: name === 'ol', n: 0 });
                }
                break;
            case 'li':
                if (!closing) {
                    const list = lists[lists.length - 1];
                    if (list) list.n += 1;
                    startBlock('\n');
                    write(`${'  '.repeat(Math.max(0, lists.length - 1))}${list?.ordered ? `${list.n}. ` : '- '}`);
                }
                break;
            case 'table':
                startBlock('\n\n');
                break;
            case 'tr':
                if (!closing) {
                    rowStack.push({ cellsInRow, rowOpen });
                    startBlock('\n');
                    cellsInRow = 0;
                    rowOpen = true;
                } else {
                    const outer = rowStack.pop() ?? { cellsInRow: 0, rowOpen: false };
                    cellsInRow = outer.cellsInRow;
                    rowOpen = outer.rowOpen;
                }
                break;
            case 'td':
            case 'th':
                if (!closing && rowOpen) {
                    if (cellsInRow > 0) write(' | ');
                    cellsInRow += 1;
                    inCell = true;
                    cellStart = true;
                } else if (closing) {
                    inCell = false;
                    // A break kept for a paragraph that never came ("one / two" needs a two) must not carry into the next cell or row
                    if (separator === ' / ') separator = '';
                }
                break;
            case 'img': {
                const alt = (attribute(attrs, 'alt') ?? '').trim();
                write(alt ? `[image: ${alt}]` : '[image]');
                break;
            }
            case 'a':
                if (!closing) link = { target: attribute(attrs, 'href'), start: out.length };
                else if (link) {
                    const label = out.slice(link.start).join('');
                    // The "back to the text" arrow of a footnote is not a link worth showing
                    if (link.target?.startsWith('#') && label.trim() === '↑') {
                        out.length = link.start;
                    } else if (label.trim()) {
                        const shown = withLink(label, link.target);
                        if (shown !== label) {
                            out.length = link.start;
                            out.push(shown);
                        }
                    }
                    link = null;
                }
                break;
            default:
                break;
        }
    }
    return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Read a .docx; `budget` is shared when the file sits inside an archive. */
export async function readWord(bytes: Uint8Array, job: ReadJob, budget?: ByteBudget): Promise<ReadOutput> {
    const maxChars = job.maxChars;
    try {
        if (bytes.length === 0) return refused('the file is empty', 'Word document (empty)', 'invalid');
        if (isOle(bytes)) {
            const legacy = job.mimeType.toLowerCase() === 'application/msword';
            return legacy
                ? refused(
                      'the old .doc format is not supported. Ask them to save it as .docx or PDF and send it again',
                      'Legacy Word (.doc) — not supported',
                      'unsupported'
                  )
                : refused(
                      'it is password-protected (or an old .doc file renamed to .docx). Ask them for an unprotected .docx or a PDF',
                      'Password-protected Word file — not readable',
                      'unsupported'
                  );
        }
        if (!isZip(bytes)) return refused('it is not a valid Word file', 'Not a valid Word file', 'invalid');

        const deadline = Date.now() + job.timeLimitMs;
        const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        // What it unpacks to is counted before mammoth, which unpacks it for itself, is given it
        const limits = READ_LIMITS.office;
        await meterOfficeFile(data, { maxEntries: limits.maxEntries, maxEntryBytes: limits.maxEntryBytes, deadline }, budget ?? new ByteBudget(limits.maxTotalBytes));

        // The time may be spent by now (the unpacking count ended just before it): no conversion is started then, and none that ends after it is accepted
        const spent = () => {
            if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
        };
        spent();
        const mammoth = await import('mammoth');
        spent();
        const result = await mammoth.convertToHtml(
            { buffer: data },
            {
                // A picture is never read into memory: its place is all that is kept
                convertImage: mammoth.images.imgElement((async (image: { altText?: string }) => ({ src: '', alt: image.altText ?? '' })) as never),
            }
        );
        spent();
        const text = wordHtmlToText(result.value);
        spent();
        if (!text) {
            return { type: 'document', text: '[Word document — no extractable text content]', summary: 'Word document (no extractable text)', noText: true };
        }
        const truncated = text.length > maxChars;
        return {
            type: 'document',
            text: truncated ? text.slice(0, maxChars) : text,
            summary: `Word document (${text.length} chars${truncated ? ', truncated' : ''})`,
            truncated,
            totalChars: text.length,
        };
    } catch (error: any) {
        if (error instanceof ReadRefusal) return refused(error.message, 'Word file could not be read safely', error.outcome);
        return refused(error?.message || 'Unknown error', 'Failed to parse Word document', 'invalid');
    }
}
