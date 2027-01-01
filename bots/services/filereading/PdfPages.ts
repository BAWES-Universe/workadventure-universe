/**
 * A PDF's pages drawn as pictures, so a model sees what the text leaves out: screens, charts, scans, layout. It runs in the parser
 * process like every reader, as a job of its own beside the text read, so a drawing that fails or runs out of time never takes the
 * words with it. Each picture is headed with its page number, which every provider and describing model can read.
 */
import { dirname, join } from 'node:path';
import { READ_LIMITS } from './limits';
import { markedAsPage } from './pageStore';
import { ReadRefusal, type PagePicture, type ReadJob, type ReadOutput } from './types';

const LABEL_HEIGHT = 40;
const LABEL_FONT = 'PageHeading';

/** The width to draw a page at: as large as a model sees without shrinking it, its heading included. */
export function pageWidth(width: number, height: number): number {
    const { longEdge, maxPatches, patch, maxScale } = READ_LIMITS.pages;
    const fits = (scale: number) => {
        const w = Math.round(width * scale);
        const h = Math.round(height * scale) + LABEL_HEIGHT;
        return Math.max(w, h) <= longEdge && Math.ceil(w / patch) * Math.ceil(h / patch) <= maxPatches;
    };
    let scale = Math.min(maxScale, longEdge / Math.max(width, height), Math.sqrt((maxPatches * patch * patch) / (width * height)));
    while (!fits(scale) && scale * Math.max(width, height) > 1) scale *= 0.98;
    return Math.max(1, Math.round(width * scale));
}

/** Which pages to draw: the ones named when the file is too long to draw whole, else from the first. */
export function pagesToDraw(total: number, max: number, named: number[] = []): number[] {
    const wanted = named.filter((page) => Number.isInteger(page) && page >= 1 && page <= total);
    if (total > max && wanted.length > 0) return [...new Set(wanted)].slice(0, max).sort((a, b) => a - b);
    return Array.from({ length: Math.max(0, Math.min(total, max)) }, (_, index) => index + 1);
}

export async function drawPdf(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const startedAt = Date.now();
    const wanted = job.draw!;
    const { PDFParse } = await import('pdf-parse');
    const { createCanvas, loadImage, GlobalFonts } = await import('@napi-rs/canvas');
    // The fonts and character maps pdf.js ships: a file that names a font without carrying it would else be drawn with no words
    const library = dirname(require.resolve('pdfjs-dist/package.json', { paths: [dirname(require.resolve('pdf-parse'))] }));
    GlobalFonts.registerFromPath(join(library, 'standard_fonts', 'LiberationSans-Regular.ttf'), LABEL_FONT);
    const parser = new PDFParse({
        data: new Uint8Array(bytes),
        standardFontDataUrl: `${join(library, 'standard_fonts')}/`,
        cMapUrl: `${join(library, 'cmaps')}/`,
        cMapPacked: true,
        maxImageSize: READ_LIMITS.pages.maxImagePixels,
    });
    const drawn: PagePicture[] = [];
    let total = 0;
    try {
        total = (await parser.getInfo()).total || 0;
        for (const page of pagesToDraw(total, wanted.max, wanted.named)) {
            // Stops with what it has while there is still time to answer
            if (Date.now() - startedAt > job.timeLimitMs * 0.75) break;
            try {
                const size = (await parser.getInfo({ parsePageInfo: true, partial: [page] })).pages[0];
                const shot = await parser.getScreenshot({ partial: [page], desiredWidth: pageWidth(size.width, size.height), imageDataUrl: false, imageBuffer: true });
                const image = await loadImage(Buffer.from(shot.pages[0].data));
                const canvas = createCanvas(image.width, image.height + LABEL_HEIGHT);
                const context = canvas.getContext('2d');
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.fillStyle = '#000000';
                context.font = `24px ${LABEL_FONT}`;
                context.fillText(`${wanted.heading} ${page} of ${total}`, 12, 28);
                context.fillRect(0, LABEL_HEIGHT - 2, canvas.width, 2);
                context.drawImage(image, 0, LABEL_HEIGHT);
                drawn.push({ page, data: markedAsPage(await canvas.encode('jpeg', READ_LIMITS.pages.jpegQuality)).toString('base64') });
            } catch {
                // One page that can't be drawn doesn't stop the others; the reply is told which pages it was given
            }
        }
    } catch (error: any) {
        throw new ReadRefusal('invalid', String(error?.message || 'its pages could not be drawn').slice(0, 200));
    } finally {
        await parser.destroy().catch(() => undefined);
    }
    return { type: 'document', summary: `PDF (${drawn.length} of ${total} pages drawn)`, drawn, metadata: { pageCount: total } };
}
