/**
 * The page pictures of PDFs people send (PdfPages), held between the read of a message's files and the reply that shows them to a
 * model. Each message keeps the pictures picked for it, under its own words and links, so another message about the same file never
 * changes what a waiting one is shown. In memory only.
 */
const KEPT_MS = 10 * 60 * 1000;
const MAX_HELD_CHARS = 64 * 1024 * 1024;

const kept = new Map<string, { at: number; pictures: string[]; size: number }>();
let held = 0;

/** What one message's pictures are kept under: its links, and its words as the model is given them. */
export function turnKey(urls: ReadonlyArray<string | undefined>, message: string): string {
    return JSON.stringify([[...new Set(urls.filter(Boolean))], message]);
}

function drop(key: string): void {
    const entry = kept.get(key);
    if (!entry) return;
    held -= entry.size;
    kept.delete(key);
}

/** Oldest first out, when too old or too much. */
function trim(now: number): void {
    for (const [key, entry] of kept) {
        if (now - entry.at <= KEPT_MS && held <= MAX_HELD_CHARS) break;
        drop(key);
    }
}

export function keepPagePictures(key: string, pictures: string[], now = Date.now()): void {
    drop(key);
    if (pictures.length > 0) {
        const size = pictures.reduce((sum, picture) => sum + picture.length, key.length);
        kept.set(key, { at: now, pictures, size });
        held += size;
    }
    trim(now);
}

export function pagePicturesOf(key: string, now = Date.now()): string[] {
    trim(now);
    return kept.get(key)?.pictures ?? [];
}

/** Said of a PDF whose page pictures nothing looked at: its words are there all the same. */
export const PAGES_UNSEEN =
    "\n[The pictures of the PDF's pages could not be looked at, so you have only its words. If what they ask depends on how the pages look, say in one short line that you could read the words but not see the pages.]";

/**
 * A JPEG comment put first in every drawn page, so a page is known by its own bytes wherever it goes. 15 bytes in all, a multiple
 * of 3, so it reads the same at the start of every page's base64.
 */
const COMMENT = Buffer.from('pdf-page ');
const PAGE_HEAD = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0x00, COMMENT.length + 2]), COMMENT]);
const PAGE_PREFIX = `data:image/jpeg;base64,${PAGE_HEAD.toString('base64')}`;

/** A drawn page's JPEG with that comment after its first marker. */
export function markedAsPage(jpeg: Buffer): Buffer {
    return Buffer.concat([PAGE_HEAD, jpeg.subarray(2)]);
}

/** Whether a picture going to a model is a page of a PDF rather than a picture somebody sent. */
export function isPagePicture(picture: string): boolean {
    return picture.startsWith(PAGE_PREFIX);
}

/** For tests. */
export function forgetPagePictures(): void {
    kept.clear();
    held = 0;
}

const NUMBERS = String.raw`\d{1,4}(?:\s*(?:-|–|to|إلى|الى)\s*\d{1,4})?`;
const NAMED = new RegExp(String.raw`(?:\bpages?\b|\bpg\b|\bpp?\.|صفحة|صفحه|صفحات|(?<![\p{L}])ص\.)\s*(${NUMBERS}(?:\s*(?:,|،|&|and|و)\s*${NUMBERS})*)`, 'giu');

/** The page numbers a message asks about ("page 37", "pages 4-6 and 9", "صفحة ٣"). */
export function pagesNamed(text: string): number[] {
    const western = text.replace(/[٠-٩۰-۹]/g, (digit) => String((digit.charCodeAt(0) - 0x0660) % 0x90));
    const pages = new Set<number>();
    for (const match of western.matchAll(NAMED)) {
        for (const part of match[1].matchAll(/(\d{1,4})(?:\s*(?:-|–|to|إلى|الى)\s*(\d{1,4}))?/g)) {
            const from = Number(part[1]);
            const to = part[2] ? Number(part[2]) : from;
            for (let page = from; page <= Math.max(from, to) && pages.size < 100; page++) pages.add(page);
        }
    }
    return [...pages].filter((page) => page > 0);
}

/** "1–3, 7" */
export function pageList(pages: number[]): string {
    const parts: string[] = [];
    for (let i = 0; i < pages.length; i++) {
        let end = i;
        while (pages[end + 1] === pages[end] + 1) end++;
        parts.push(end > i ? `${pages[i]}–${pages[end]}` : String(pages[i]));
        i = end;
    }
    return parts.join(', ');
}
