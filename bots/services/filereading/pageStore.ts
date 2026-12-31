/**
 * The page pictures of PDFs people send (PdfPages), held between the read of a message's files and the reply that shows them to a
 * model, and briefly after for a reply that waits in line. In memory only, under the file's own link, so nothing but a message that
 * carries that link finds them.
 */
const KEPT_MS = 10 * 60 * 1000;
const MAX_HELD_CHARS = 64 * 1024 * 1024;

const kept = new Map<string, { at: number; pictures: string[]; size: number }>();
let held = 0;

function drop(url: string): void {
    const entry = kept.get(url);
    if (!entry) return;
    held -= entry.size;
    kept.delete(url);
}

/** Oldest first out, when too old or too much. */
function trim(now: number): void {
    for (const [url, entry] of kept) {
        if (now - entry.at <= KEPT_MS && held <= MAX_HELD_CHARS) break;
        drop(url);
    }
}

export function keepPagePictures(url: string, pictures: string[], now = Date.now()): void {
    drop(url);
    if (pictures.length > 0) {
        const size = pictures.reduce((sum, picture) => sum + picture.length, 0);
        kept.set(url, { at: now, pictures, size });
        held += size;
    }
    trim(now);
}

export function pagePicturesOf(url: string, now = Date.now()): string[] {
    trim(now);
    return kept.get(url)?.pictures ?? [];
}

/** Said of a PDF whose page pictures nothing looked at: its words are there all the same. */
export const PAGES_UNSEEN =
    "\n[The pictures of the PDF's pages could not be looked at, so you have only its words. If what they ask depends on how the pages look, say in one short line that you could read the words but not see the pages.]";

/** Whether a picture going to a model is a page of a PDF rather than a picture somebody sent. */
export function isPagePicture(picture: string): boolean {
    for (const entry of kept.values()) if (entry.pictures.includes(picture)) return true;
    return false;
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
