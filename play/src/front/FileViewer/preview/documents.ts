import { assertUnpackedWithin, MAX_UNPACKED_BYTES, zipUnpackedSize } from "../zipSize";
import { decodeText, parseCsv } from "../textFiles";
import type { SheetCell } from "../spreadsheet";
import { drawImage, imageOf, rasterType, sheet, textPage, HEIGHT, WIDTH } from "./canvas";
import type { Preview } from "./preview";

export async function pdf(bytes: ArrayBuffer): Promise<Preview> {
    const { loadPdfJs, pdfDocumentOptions } = await import("../pdfjs");
    const { lib } = await loadPdfJs();
    const task = lib.getDocument(pdfDocumentOptions(new Uint8Array(bytes)));
    try {
        const doc = await task.promise;
        const page = await doc.getPage(1);
        const bounds = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(WIDTH / bounds.width, HEIGHT / bounds.height) });
        const ctx = sheet();
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        ctx.drawImage(canvas, (WIDTH - canvas.width) / 2, (HEIGHT - canvas.height) / 2);
        return { picture: imageOf(ctx.canvas), count: doc.numPages, unit: "page" };
    } finally {
        await task.destroy();
    }
}

// Rasterize only our two readers' cleaned, self-contained snapshots. The browser's image
// context has no scripts, navigation, links, external resources or live document.
async function firstPage(srcdoc: string, width: number, height: number, word = false) {
    const template = document.createElement("template");
    template.innerHTML = srcdoc;
    const content = template.content;
    content.querySelectorAll("meta,script,link,base,iframe,object,embed").forEach((el) => el.remove());
    if (word) {
        Array.from(content.querySelectorAll("section.docx"))
            .slice(1)
            .forEach((el) => el.remove());
        const sheet = content.querySelector<HTMLElement>("section.docx");
        const h = sheet?.style.minHeight || sheet?.style.height;
        if (h && /^(\d+\.?\d*|\.\d+)(px|pt)$/.test(h)) height = parseFloat(h) * (h.endsWith("pt") ? 96 / 72 : 1);
        const style = document.createElement("style");
        style.textContent =
            ".docx-wrapper{padding:0!important;background:white!important}.docx-wrapper>section.docx{margin:0!important;box-shadow:none!important}";
        content.append(style);
    }
    if (![width, height].every((v) => Number.isFinite(v) && v > 0 && v <= 20000)) throw new Error("bounds");
    const xml = new XMLSerializer().serializeToString(content);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="background:white;width:100%;height:100%;overflow:hidden">${xml}</div></foreignObject></svg>`;
    const image = new Image();
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await image.decode();
    const ctx = sheet();
    ctx.drawImage(image, 0, 0);
    return imageOf(ctx.canvas);
}

export async function word(bytes: ArrayBuffer): Promise<Preview> {
    const { renderWordDocument } = await import("../wordDocument");
    const doc = await renderWordDocument(bytes);
    return {
        picture: await firstPage(doc.srcdoc, doc.pageWidth, doc.pageWidth * 1.414, true),
        count: doc.pageCount,
        unit: "page",
    };
}

export async function slides(bytes: ArrayBuffer): Promise<Preview> {
    const { readSlides } = await import("../slides");
    const deck = await readSlides(bytes);
    return {
        picture: await firstPage(await deck.render(1), deck.width, deck.height),
        count: deck.count,
        unit: "slide",
    };
}

export async function table(bytes: ArrayBuffer, csv: boolean): Promise<Preview> {
    const workbook = csv ? undefined : await (await import("../spreadsheet")).readSpreadsheet(bytes);
    const rows: SheetCell[][] = workbook
        ? workbook[0].rows
        : parseCsv(decodeText(new Uint8Array(bytes)).text, true)
              .rows.slice(0, 7)
              .map((row) => row.map((text) => ({ text, number: false })));
    const ctx = sheet("#fff");
    const w = WIDTH / Math.min(4, Math.max(...rows.slice(0, 7).map((row) => row.length), 1));
    rows.slice(0, 7).forEach((row, y) =>
        row.slice(0, 4).forEach((cell, x) => {
            ctx.fillStyle = cell.style?.fill ?? (y === 0 ? "#e6e9ee" : "#fff");
            ctx.fillRect(x * w, y * 64, w, 64);
            ctx.strokeStyle = "#dcdce1";
            ctx.strokeRect(x * w, y * 64, w, 64);
            ctx.fillStyle = cell.style?.color ?? "#231e2e";
            ctx.font = (cell.style?.bold ?? y === 0 ? "bold " : "") + "24px sans-serif";
            ctx.fillText(cell.text.slice(0, 25), x * w + 9, y * 64 + 40, w - 18);
        })
    );
    return { picture: imageOf(ctx.canvas), count: workbook?.length, unit: "sheet" };
}

export async function archive(bytes: ArrayBuffer, ext: string): Promise<Preview> {
    if ((zipUnpackedSize(bytes) ?? Infinity) > MAX_UNPACKED_BYTES) throw new Error("zip");
    await assertUnpackedWithin(bytes, MAX_UNPACKED_BYTES);
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(bytes);
    const files = Object.values(zip.files).filter((file) => !file.dir);
    const generic = ext === "zip";
    const images = files.filter((file) =>
        generic
            ? /\.(png|jpg|jpeg|webp)$/i.test(file.name)
            : /^(preview(-web|-micro)?|QuickLook\/Thumbnail|Thumbnails\/thumbnail|docProps\/thumbnail)\.(png|jpg|jpeg|webp)$/i.test(
                  file.name
              )
    );
    images.sort((a, b) => Number(/micro|web/i.test(a.name)) - Number(/micro|web/i.test(b.name)));
    const ctx = sheet();
    let drawn = 0;
    const split = generic && images.length > 1;
    for (const item of images.slice(0, split ? 4 : 1)) {
        // eslint-disable-next-line no-await-in-loop
        const data = await item.async("uint8array");
        const type = rasterType(data);
        if (!type || data.length > 20 * 1024 * 1024) continue;
        // eslint-disable-next-line no-await-in-loop
        await drawImage(
            ctx,
            new Blob([data], { type }),
            split ? (drawn % 2) * 370 : 0,
            split ? Math.floor(drawn / 2) * 222 : 0,
            split ? 368 : WIDTH,
            split ? 220 : HEIGHT
        );
        drawn++;
    }
    if (generic)
        return {
            picture: drawn
                ? imageOf(ctx.canvas)
                : textPage(
                      files
                          .slice(0, 9)
                          .map((file) => file.name)
                          .join("\n")
                  ),
            count: files.length,
            unit: "file",
        };
    if (drawn) return { picture: imageOf(ctx.canvas) };
    const source = zip.file(ext === "pptx" ? "ppt/slides/slide1.xml" : "content.xml");
    if (source) {
        const words = (await source.async("text"))
            .slice(0, 50000)
            .replace(/<[^<>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
        if (words) return { picture: textPage(words) };
    }
    return { reason: "missing" };
}

/** Only read the document text stream or text atoms of the first slide. Fonts and master styles aren't the user's words. */
export async function legacyWords(bytes: ArrayBuffer, wordFile: boolean) {
    const { CFB } = await import("xlsx");
    const compound = CFB.read(new Uint8Array(bytes), { type: "array" });
    const stream = CFB.find(compound, wordFile ? "WordDocument" : "PowerPoint Document")?.content as
        | Uint8Array
        | undefined;
    if (!stream) return "";
    const data = new Uint8Array(stream);
    const view = new DataView(data.buffer);
    if (wordFile) {
        const start = view.getUint32(24, true);
        const end = Math.min(view.getUint32(28, true), start + 3600);
        if (start < 32 || end > data.length || end <= start) return "";
        const body = data.subarray(start, end);
        const wide = body.subarray(0, 128).some((byte, i) => i % 2 === 1 && byte === 0);
        return new TextDecoder(wide ? "utf-16le" : "windows-1252")
            .decode(body)
            .replace(/[\r\v]/g, "\n")
            .trim();
    }
    const words: string[] = [];
    let end = 0;
    for (let pos = 0; pos + 8 <= data.length && words.length < 12; ) {
        if (end && pos >= end) break;
        const container = (view.getUint16(pos, true) & 15) === 15;
        const id = view.getUint16(pos + 2, true);
        const length = view.getUint32(pos + 4, true);
        pos += 8;
        if (length > data.length - pos) break;
        if (container) {
            if (id === 1006) end = pos + length;
            continue;
        }
        if (end && (id === 4000 || id === 4008)) {
            words.push(
                new TextDecoder(id === 4000 ? "utf-16le" : "windows-1252")
                    .decode(data.subarray(pos, pos + Math.min(length, 3600)))
                    .replace(/\r/g, "\n")
                    .trim()
            );
        }
        pos += length;
    }
    return words.join("\n").trim();
}
