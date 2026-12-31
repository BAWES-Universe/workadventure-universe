/**
 * The real look of a file for its tile: a picture or a video's first frame, the first page of a PDF, the first rows of a
 * sheet, the first lines of a text. Big files and other kinds are drawn as their kind instead, so a list never downloads much.
 */
import { decodeText, parseCsv } from "../../../FileViewer/textFiles";
import { extensionOf, fileKindOf } from "../../../FileViewer/fileKinds";
import { fetchStoredFile } from "../../../FileViewer/storedFile";

export type PreviewKind = "picture" | "video" | "pdf" | "sheet" | "text" | "document" | "sound" | "code" | "other";

export function previewKind(name: string): PreviewKind {
    if (/\.(mp4|mov|webm|m4v)$/i.test(name)) return "video";
    switch (fileKindOf(name)) {
        case "image":
            return "picture";
        case "pdf":
            return "pdf";
        case "csv":
        case "excel":
            return "sheet";
        case "text":
        case "markdown":
            return "text";
        case "json":
        case "code":
            return "code";
        case "word":
        case "oldword":
            return "document";
        case "audio":
            return "sound";
        default:
            return /\.(zip|pptx?|pages|key|numbers)$/i.test(name) ? "document" : "other";
    }
}

/** The most that is read to draw one tile. */
export const PREVIEW_MAX: Partial<Record<PreviewKind, number>> = {
    pdf: 6 * 1024 * 1024,
    sheet: 1024 * 1024,
    text: 256 * 1024,
    code: 256 * 1024,
};

export function canReadPreview(kind: PreviewKind, sizeBytes: number | null): boolean {
    const most = PREVIEW_MAX[kind];
    return most !== undefined && sizeBytes !== null && sizeBytes <= most;
}

export type Drawn = { as: "rows"; rows: string[][] } | { as: "lines"; text: string } | { as: "page"; url: string };

const ROWS = 5;
const COLUMNS = 3;

async function draw(kind: PreviewKind, name: string, bytes: ArrayBuffer): Promise<Drawn | undefined> {
    if (kind === "text" || kind === "code") {
        const text = decodeText(new Uint8Array(bytes)).text.slice(0, 400).trim();
        return text ? { as: "lines", text } : undefined;
    }
    if (kind === "sheet") {
        let rows: string[][];
        if (extensionOf(name) === "csv") rows = parseCsv(decodeText(new Uint8Array(bytes)).text, true).rows;
        else {
            const { readSpreadsheet } = await import("../../../FileViewer/spreadsheet");
            rows = (await readSpreadsheet(bytes))[0]?.rows.map((row) => row.map((cell) => cell.text)) ?? [];
        }
        const first = rows.slice(0, ROWS).map((row) => row.slice(0, COLUMNS));
        return first.some((row) => row.some((cell) => cell !== "")) ? { as: "rows", rows: first } : undefined;
    }
    if (kind === "pdf") {
        const { loadPdfJs, pdfDocumentOptions } = await import("../../../FileViewer/pdfjs");
        const { lib } = await loadPdfJs();
        const task = lib.getDocument(pdfDocumentOptions(new Uint8Array(bytes)));
        try {
            const page = await (await task.promise).getPage(1);
            const viewport = page.getViewport({ scale: 320 / page.getViewport({ scale: 1 }).width });
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(viewport.width);
            // Only the top of the page shows in a tile
            canvas.height = Math.min(Math.round(viewport.height), 240);
            await page.render({ canvas, viewport }).promise;
            return { as: "page", url: canvas.toDataURL("image/jpeg", 0.8) };
        } finally {
            task.destroy().catch(() => undefined);
        }
    }
    return undefined;
}

const drawn = new Map<string, Promise<Drawn | undefined>>();
let turn: Promise<unknown> = Promise.resolve();
const DOWNLOAD_TIMEOUT_MS = 10_000;

/** Start the clock only when this tile reaches the front, and cover the body as well as the headers. */
async function download(href: string, fetcher: typeof fetch): Promise<ArrayBuffer | undefined> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            resolve(undefined);
            controller.abort();
        }, DOWNLOAD_TIMEOUT_MS);
    });
    try {
        const bytes = fetcher(href, { signal: controller.signal }).then((response) =>
            response.ok ? response.arrayBuffer() : undefined
        );
        return await Promise.race([bytes, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/** Share pending and successful previews. Leave failures available to try again on the next visit. */
export function loadPreview(
    kind: PreviewKind,
    name: string,
    href: string,
    fetcher: typeof fetch = fetchStoredFile
): Promise<Drawn | undefined> {
    let held = drawn.get(href);
    if (!held) {
        held = turn.then(async () => {
            let result: Drawn | undefined;
            try {
                const bytes = await download(href, fetcher);
                if (bytes) result = await draw(kind, name, bytes);
            } catch (error) {
                console.warn("Could not draw a file's preview", error);
            }
            if (!result) drawn.delete(href);
            return result;
        });
        drawn.set(href, held);
        turn = held;
    }
    return held;
}
