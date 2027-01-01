/**
 * The pages of a PDF reach a model as pictures beside its words: drawn in the reader process, sent the way a photo is, and
 * looked at again by page with open_file.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';

import { BaseBehavior, type BehaviorConfig } from '../behaviors/BaseBehavior';
import { startTurnMedia } from '../ai/ArtifactMedia';
import { formatFileResult, runFileTool, type FileToolContext } from '../ai/FileTools';
import { FileParser } from '../services/FileParser';
import { readDocument } from '../services/filereading/DocumentReaders';
import { inlineExecutor, ParserPool, processExecutor } from '../services/filereading/ParserPool';
import { pagesToDraw, pageWidth } from '../services/filereading/PdfPages';
import { forgetPagePictures, isPagePicture, keepPagePictures, pageList, pagePicturesOf, pagesNamed, claimsPagePictures, pageShownLine, pictureNote, withoutPageClaims } from '../services/filereading/pageStore';
import { makePagedPdf } from './helpers/office';

const PDF = 'application/pdf';
const names = (count: number) => Array.from({ length: count }, (_, i) => `Page number ${i + 1}`);
const loadedPdfs = (files: Record<string, Uint8Array>) => new Map(Object.entries(files).map(([url, bytes]) => [url, { bytes: bytes.slice().buffer as ArrayBuffer, type: PDF }]));

class Reader extends BaseBehavior {
    constructor() {
        super({} as BehaviorConfig);
    }
    update(): void {}
    onChatMessage(): Promise<void> {
        return Promise.resolve();
    }
    getConversationMemory(): any {
        return null;
    }
    generateAIResponseStream(): Promise<void> {
        return Promise.resolve();
    }
    async read(message: string, urls: string[]): Promise<{ text: string; pictures: string[] }> {
        const [primary, ...gallery] = urls;
        const text = await this.formatParsedAttachment(message, primary, PDF, 'file', gallery, 'bot-1', undefined, 2000);
        return { text, pictures: await this.pictures(text, urls) };
    }
    pictures(text: string, urls: string[]): Promise<string[]> {
        const [primary, ...gallery] = urls;
        return this.collectImageUrls(primary, 'file', PDF, gallery, text);
    }
}

describe('which pages, and how large', () => {
    it('draws from the first page, or the pages named when the file is too long to draw whole', () => {
        expect(pagesToDraw(6, 20)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(pagesToDraw(45, 20)).toHaveLength(20);
        expect(pagesToDraw(45, 20, [37, 38])).toEqual([37, 38]);
        // A short file is drawn whole even when one page is named
        expect(pagesToDraw(6, 20, [3])).toEqual([1, 2, 3, 4, 5, 6]);
        // A page the file doesn't have is not a choice
        expect(pagesToDraw(45, 3, [99])).toEqual([1, 2, 3]);
    });

    it('reads page numbers a person names, in English and Arabic', () => {
        expect(pagesNamed('What is on page 37?')).toEqual([37]);
        expect(pagesNamed('compare pages 4-6 and 9')).toEqual([4, 5, 6, 9]);
        expect(pagesNamed('see p. 12')).toEqual([12]);
        expect(pagesNamed('ماذا في صفحة ٣؟')).toEqual([3]);
        expect(pagesNamed('الصفحات ٢ و ٥')).toEqual([2, 5]);
        expect(pagesNamed('there are 2 pages, 5 pictures')).toEqual([]);
        expect(pageList([1, 2, 3, 7, 9, 10])).toBe('1–3, 7, 9–10');
    });

    it('keeps a picture within what a model sees without shrinking it, heading included', () => {
        for (const [width, height] of [[595, 842], [842, 595], [200, 6000], [6000, 200], [100, 100], [3000, 3000], [10, 10000], [10, 3900], [612, 1009]]) {
            const w = pageWidth(width, height);
            // Too tall even one point wide: the drawing itself is scaled down (below)
            if (w === 1) continue;
            const h = Math.ceil((height * w) / width) + 40;
            expect(Math.max(w, h)).toBeLessThanOrEqual(1568);
            expect(Math.ceil(w / 28) * Math.ceil(h / 28)).toBeLessThanOrEqual(1568);
        }
    });

    it('takes every claim of a page picture back out of the words, and nothing else', () => {
        const words = `Read this.\n${pictureNote([1, 2], 2, 'PDF page')}\n${pictureNote([3], 40, 'File 2 page')}\n${pageShownLine('f3', 37, 40)}\n[an ordinary note]`;
        expect(claimsPagePictures(words)).toBe(true);
        const without = withoutPageClaims(words);
        expect(without).not.toMatch(/attached as pictures|also attached|is now with the pictures/);
        expect(without).toContain('Page 37 of 40 is not attached here.');
        expect(without).toContain('Read this.');
        expect(without).toContain('[an ordinary note]');
        expect(claimsPagePictures(without)).toBe(false);
    });

    it('tells the model which pages it was and was not given', () => {
        expect(pictureNote([1, 2], 2, 'PDF page')).toContain('All its pages (2)');
        expect(pictureNote([1, 2], 40, 'PDF page')).toContain('pages 1–2 of its 40');
        expect(pictureNote([], 0, 'PDF page')).toContain('read the words but not see the pages');
    });
});

describe('pages drawn in the reader process', () => {
    beforeAll(() => ParserPool.useForTests(new ParserPool({ ...ParserPool.configFromEnvironment(), executor: processExecutor() })));
    afterAll(() => ParserPool.useForTests(new ParserPool({ ...ParserPool.configFromEnvironment(), executor: inlineExecutor(readDocument) })));

    it('gives each page as a headed JPEG, with the words of a font the file does not carry', async () => {
        const url = 'https://files.example.com/two.pdf';
        const drawn = await FileParser.withLoadedFiles(loadedPdfs({ [url]: makePagedPdf(['WWWWWWWWWW', 'two']) }), () => FileParser.drawPdfPages(url, { max: 20, heading: 'PDF page' }));
        expect(drawn.total).toBe(2);
        expect(drawn.pages.map((page) => page.page)).toEqual([1, 2]);
        const image = await loadImage(Buffer.from(drawn.pages[0].data, 'base64'));
        const canvas = createCanvas(image.width, image.height);
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        // Ink below the heading: the page's own words
        const body = context.getImageData(0, 80, image.width, image.height - 80).data;
        let dark = 0;
        for (let i = 0; i < body.length; i += 4) if (body[i] < 100) dark++;
        expect(dark).toBeGreaterThan(500);
    }, 60_000);

    it('keeps a page that is one long strip within the long edge, with its heading', async () => {
        const url = 'https://files.example.com/strip.pdf';
        const bytes = new Uint8Array(Buffer.from(Buffer.from(makePagedPdf(['x'])).toString('latin1').replace('[0 0 300 400]', '[0 0 2 9999]'), 'latin1'));
        const drawn = await FileParser.withLoadedFiles(loadedPdfs({ [url]: bytes }), () => FileParser.drawPdfPages(url, { max: 1, heading: 'PDF page' }));
        const image = await loadImage(Buffer.from(drawn.pages[0].data, 'base64'));
        expect(image.height).toBeLessThanOrEqual(1568);
        expect(image.width).toBeGreaterThanOrEqual(360);
    }, 60_000);

    it('gives no pictures, and no error, for a file that is not a PDF', async () => {
        const url = 'https://files.example.com/bad.pdf';
        const drawn = await FileParser.withLoadedFiles(loadedPdfs({ [url]: new Uint8Array(Buffer.from('not a pdf at all')) }), () => FileParser.drawPdfPages(url, { max: 20, heading: 'PDF page' }));
        expect(drawn.pages).toEqual([]);
    }, 60_000);
});

describe('a PDF somebody sends', () => {
    beforeEach(() => forgetPagePictures());

    it('reaches the model as its words and a picture of each page', async () => {
        const url = 'https://files.example.com/three.pdf';
        const read = await FileParser.withLoadedFiles(loadedPdfs({ [url]: makePagedPdf(names(3)) }), () => new Reader().read('look', [url]));
        expect(read.text).toContain('Page number 3');
        expect(read.text).toContain('All its pages (3)');
        expect(read.pictures).toHaveLength(3);
        expect(read.pictures.every((picture) => picture.startsWith('data:image/jpeg;base64,') && isPagePicture(picture))).toBe(true);
    }, 30_000);

    it('gives one reply at most twenty page pictures across its files', async () => {
        const a = 'https://files.example.com/a.pdf';
        const b = 'https://files.example.com/b.pdf';
        const read = await FileParser.withLoadedFiles(loadedPdfs({ [a]: makePagedPdf(names(15)), [b]: makePagedPdf(names(15)) }), () => new Reader().read('both', [a, b]));
        expect(read.pictures).toHaveLength(20);
        expect(read.text).toContain('headed "File 1 page N of 15"');
        expect(read.text).toContain('pages 1–5 of its 15');
    }, 60_000);

    it('shows the page asked about in a long file', async () => {
        const url = 'https://files.example.com/long.pdf';
        const read = await FileParser.withLoadedFiles(loadedPdfs({ [url]: makePagedPdf(names(25)) }), () => new Reader().read('what is on page 23?', [url]));
        expect(read.pictures).toHaveLength(1);
        expect(read.text).toContain('pages 23 of its 25');
    }, 30_000);

    it('gives all of a message’s PDFs one time to be drawn in', async () => {
        const urls = ['a', 'b', 'c'].map((name) => `https://files.example.com/${name}-slow.pdf`);
        vi.useFakeTimers({ toFake: ['Date'] });
        const draw = vi.spyOn(FileParser, 'drawPdfPages').mockImplementation(async () => {
            vi.setSystemTime(Date.now() + 12_000);
            return { pages: [], total: 0 };
        });
        try {
            await FileParser.withLoadedFiles(loadedPdfs(Object.fromEntries(urls.map((url) => [url, makePagedPdf(['x'])]))), () => new Reader().read('look', urls));
            // The third is not started at all: the first two used the time
            expect(draw.mock.calls.map((call) => call[1].withinMs)).toEqual([20_000, 8_000]);
        } finally {
            draw.mockRestore();
            vi.useRealTimers();
        }
    });

    it('words a message by its pictures, so a changed file behind the same link is a different message', () => {
        expect(pictureNote([1], 1, 'PDF page', ['one'])).not.toBe(pictureNote([1], 1, 'PDF page', ['two']));
        expect(pictureNote([1], 1, 'PDF page', ['one'])).toBe(pictureNote([1], 1, 'PDF page', ['one']));
    });

    it('keeps its words when the pages cannot be drawn', async () => {
        const url = 'https://files.example.com/words.pdf';
        const draw = vi.spyOn(FileParser, 'drawPdfPages').mockResolvedValueOnce({ pages: [], total: 0 });
        const read = await FileParser.withLoadedFiles(loadedPdfs({ [url]: makePagedPdf(['Still here']) }), () => new Reader().read('look', [url]));
        draw.mockRestore();
        expect(read.text).toContain('Still here');
        expect(read.text).toContain('could not be attached as pictures');
        expect(read.pictures).toEqual([]);
    });

    it('keeps a waiting message its own pictures when another message about the same file is read', async () => {
        const x = 'https://files.example.com/x.pdf';
        const y = 'https://files.example.com/y.pdf';
        const files = () => loadedPdfs({ [x]: makePagedPdf(names(25)), [y]: makePagedPdf(names(25)) });
        const reader = new Reader();
        const first = await FileParser.withLoadedFiles(files(), () => reader.read('both', [x, y]));
        const second = await FileParser.withLoadedFiles(files(), () => reader.read('what is on page 23?', [y]));
        expect(second.pictures).toHaveLength(1);
        // The first one's budget went to its first file: it still has those twenty, and nothing of the second's
        expect(await reader.pictures(first.text, [x, y])).toEqual(first.pictures);
        expect(first.pictures).toHaveLength(20);
    }, 60_000);

    it('forgets the pictures after a while', () => {
        keepPagePictures('a message', ['data:image/jpeg;base64,AAAA'], 1_000);
        expect(pagePicturesOf('a message', 2_000)).toHaveLength(1);
        expect(pagePicturesOf('a message', 1_000 + 11 * 60 * 1000)).toEqual([]);
    });

    it('is not offered to an artifact as media', () => {
        expect(startTurnMedia('hi', ['data:image/jpeg;base64,AAAA'])).toEqual([]);
    });
});

describe('open_file on a page of a PDF', () => {
    const file = { ref: 'f3', name: 'plan.pdf', kind: 'document', source: 'person', line: null, pages: 9, lengthSeconds: null, inThisChat: true, text: { state: 'kept', chars: 10 }, createdAt: '2026-12-31T10:00:00Z', store: { url: 'https://files.example.com/plan.pdf' }, made: null };
    const context = (seePage?: FileToolContext['seePage']): FileToolContext =>
        ({
            admin: { readBotFile: vi.fn(async () => ({ file, text: 'words', at: 0, end: 5, next: null })) } as any,
            call: {} as any,
            limits: { findResults: 5, partChars: 100, fileTextChars: 100 },
            artifacts: false,
            linkOf: async () => 'https://files.example.com/plan.pdf',
            send: async () => null,
            ...(seePage ? { seePage } : {}),
        }) as FileToolContext;

    it('asks for that page and says it is with the pictures', async () => {
        const seePage = vi.fn(async () => ({ page: 4, total: 9, shown: true as const }));
        const result = await runFileTool('open_file', { id: 'f3', page: 4 }, context(seePage));
        expect(seePage).toHaveBeenCalledWith('https://files.example.com/plan.pdf', 4, 'f3');
        expect(formatFileResult('open_file', result)).toContain('headed "f3 page 4 of 9"');
    });

    it('looks at a few pages in a row, and stops at the first that cannot be seen', async () => {
        const seePage = vi.fn(async (_url: string, page: number) => (page <= 9 ? { page, total: 9, shown: true as const } : { pageError: 'That PDF has 9 pages.' }));
        await runFileTool('open_file', { id: 'f3', page: 2, toPage: 40 }, context(seePage));
        expect(seePage.mock.calls.map((call) => call[1])).toEqual([2, 3, 4, 5, 6]);
        seePage.mockClear();
        const result = await runFileTool('open_file', { id: 'f3', page: 9, toPage: 12 }, context(seePage));
        expect(seePage).toHaveBeenCalledTimes(2);
        expect(formatFileResult('open_file', result)).toContain('That PDF has 9 pages.');
    });

    it('passes on what a describing model saw, or why nothing could', async () => {
        const seen = await runFileTool('open_file', { id: 'f3', page: 2 }, context(async () => ({ page: 2, total: 9, seen: 'A bar chart.' })));
        expect(formatFileResult('open_file', seen)).toContain('A bar chart.');
        const not = await runFileTool('open_file', { id: 'f3', page: 2 }, context(async () => ({ pageError: 'Nothing here can look at pictures.' })));
        expect(formatFileResult('open_file', not)).toContain('Nothing here can look at pictures.');
    });

    it('reads the words as before when no page is asked for', async () => {
        const seePage = vi.fn();
        const result = await runFileTool('open_file', { id: 'f3' }, context(seePage));
        expect(seePage).not.toHaveBeenCalled();
        expect(result.text).toBe('words');
    });
});
