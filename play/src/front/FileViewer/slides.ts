import type { SlideRendererOptions } from "@aiden0z/pptx-renderer";
import { assertUnpackedWithin, MAX_UNPACKED_BYTES, zipUnpackedSize } from "./zipSize";
import { snapshotSlide, type SlideFont } from "./slidesFrame";

export type SlideFailure = "password" | "size" | "unsupported" | "invalid";

export class SlideError extends Error {
    constructor(readonly reason: SlideFailure) {
        super(reason);
    }
}

/** An Office encrypted package is a compound file, unlike the normal ZIP. Check the named stream as well as
 * the signature so an old PowerPoint file renamed .pptx doesn't get a misleading password message.
 * https://learn.microsoft.com/en-us/openspecs/office_file_formats/ms-offcrypto/ */
export function protectedSlides(bytes: ArrayBuffer): boolean {
    const data = new Uint8Array(bytes);
    if ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((n, i) => data[i] === n)) {
        const name = "EncryptionInfo\0";
        // Compound directory entries are 128 bytes, with the UTF-16LE stream name first.
        // https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-cfb/
        for (let i = 512; i + 128 <= data.length; i += 128) {
            if (data[i] === 69 && new TextDecoder("utf-16le").decode(data.subarray(i, i + name.length * 2)) === name)
                return true;
        }
    }
    // PKWARE APPNOTE 4.4.4, general-purpose bit 0.
    return data.length >= 8 && new DataView(bytes).getUint32(0, true) === 0x04034b50 && (data[6] & 1) !== 0;
}

export interface SlideMatch {
    page: number;
    bounds: { x: number; y: number; w: number; h: number };
}

export interface Slides {
    width: number;
    height: number;
    count: number;
    find: (query: string) => SlideMatch[];
    render: (page: number) => Promise<string>;
}

function parseXml(xml: string): XMLDocument {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new SlideError("invalid");
    const document = new DOMParser().parseFromString(xml, "application/xml");
    if (document.querySelector("parsererror")) throw new SlideError("invalid");
    return document;
}

/** The renderer skips what its author hid (cNvPr@hidden, with everything grouped in it) but still finds its words. Taken
 * out before the deck is read, so a search never points at something that isn't on the slide. */
function dropHidden(parts: Map<string, string>, template = false) {
    for (const [path, xml] of parts) {
        if (!/\shidden\s*=/.test(xml)) continue;
        const document = parseXml(xml);
        let changed = false;
        for (const properties of Array.from(document.getElementsByTagNameNS("*", "cNvPr"))) {
            if (!/^(1|true)$/.test(properties.getAttribute("hidden")?.trim() ?? "")) continue;
            const node = properties.parentElement?.parentElement;
            // The slide's own root group stays, and a layout's hidden placeholder still says where its text goes
            if (!node || node.localName === "spTree" || node.localName === "cSld") continue;
            if (template && node.getElementsByTagNameNS("*", "ph").length) continue;
            node.remove();
            changed = true;
        }
        if (changed) parts.set(path, new XMLSerializer().serializeToString(document));
    }
}

/** PptxGenJS writes even a single label row as multiLvlStrRef. The 1.4.0 renderer otherwise drops that axis.
 * Preserve the exact cached points and formula. Never guess which row to use if there really are several.
 * https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.drawing.charts.multilevelstringcache */
function normalizeCategories(charts: Map<string, string>) {
    const ns = "http://schemas.openxmlformats.org/drawingml/2006/chart";
    for (const [path, xml] of charts) {
        if (!xml.includes("multiLvlStrRef")) continue;
        const document = parseXml(xml);
        for (const ref of Array.from(document.getElementsByTagNameNS(ns, "multiLvlStrRef"))) {
            const levels = ref.getElementsByTagNameNS(ns, "lvl");
            const cache = ref.getElementsByTagNameNS(ns, "multiLvlStrCache")[0];
            if (!cache || levels.length !== 1) throw new SlideError("unsupported");
            const prefix = ref.prefix ? ref.prefix + ":" : "";
            const strings = document.createElementNS(ns, prefix + "strRef");
            const values = document.createElementNS(ns, prefix + "strCache");
            levels[0].replaceWith(...Array.from(levels[0].childNodes));
            values.append(...Array.from(cache.childNodes));
            cache.replaceWith(values);
            strings.append(...Array.from(ref.childNodes));
            ref.replaceWith(strings);
        }
        charts.set(path, new XMLSerializer().serializeToString(document));
    }
}

const EMBEDDED_FAMILY = /^__pptx_embedded_\d+_\d+$/;

/**
 * Keeps the bytes of each embedded font as the library makes its FontFace. It unpacks and checks them (licence bits and
 * sizes too) inside the drawing call and hands them out nowhere else, and a FontFace doesn't give its bytes back.
 * Drawing is synchronous, so nothing else on the page meets the stand-in. Returns what puts the browser's own back.
 */
function keepFonts(fonts: Map<string, SlideFont>): () => void {
    const Native = globalThis.FontFace;
    if (typeof Native !== "function") return () => undefined;
    globalThis.FontFace = class extends Native {
        constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
            super(family, source, descriptors);
            if (typeof source === "string" || !EMBEDDED_FAMILY.test(family)) return;
            const bold = descriptors?.weight === "700";
            const italic = descriptors?.style === "italic";
            fonts.set(`${family} ${bold} ${italic}`, { family, bold, italic, data: new Blob([source]) });
        }
    };
    return () => {
        globalThis.FontFace = Native;
    };
}

function checkCancelled(signal?: AbortSignal): void {
    if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

/**
 * Adapt just the model, search and disposable single-slide renderer. Never hand the library the visible viewer.
 * https://github.com/aiden0z/pptx-renderer/tree/v1.4.0#quick-start
 */
export async function readSlides(bytes: ArrayBuffer, signal?: AbortSignal): Promise<Slides> {
    if (protectedSlides(bytes)) throw new SlideError("password");
    const listed = zipUnpackedSize(bytes);
    if (listed === undefined) throw new SlideError("invalid");
    if (listed > MAX_UNPACKED_BYTES) throw new SlideError("size");
    await assertUnpackedWithin(bytes, MAX_UNPACKED_BYTES);
    checkCancelled(signal);
    const { parseZip, RECOMMENDED_ZIP_LIMITS, buildPresentation, renderSlide, searchPresentation } = await import(
        "@aiden0z/pptx-renderer"
    );
    const files = await parseZip(bytes, RECOMMENDED_ZIP_LIMITS);
    checkCancelled(signal);
    // Parse the model up front. The library's lazy models do not know hidden state until materialized.
    normalizeCategories(files.charts);
    dropHidden(files.slides);
    dropHidden(files.slideLayouts, true);
    dropHidden(files.slideMasters, true);
    const presentation = buildPresentation(files);
    const { width, height } = presentation;
    const visible = presentation.slides.filter((slide) => !slide.hidden);
    if (!visible.length || ![width, height].every((v) => Number.isFinite(v) && v > 0)) throw new SlideError("invalid");
    // Use the same source precedence as the library. A linked-only picture would otherwise show its
    // English fallback inside a translated preview. Never search or rewrite the author's slide text.
    // https://github.com/aiden0z/pptx-renderer/blob/v1.4.0/src/renderer/ImageRenderer.ts
    for (const slide of visible) {
        for (const node of slide.nodes) {
            if (node.nodeType !== "picture" || node.hidden || node.isVideo || node.isAudio) continue;
            const source = node.blipEmbed || node.blipLink;
            if (source && slide.rels.get(source)?.targetMode?.trim().toLowerCase() === "external") {
                throw new SlideError("unsupported");
            }
        }
    }
    const pageFor = new Map(visible.map((slide, index) => [slide, index + 1]));
    // Share work between a thumbnail and the slide currently loading. Release snapshots when no longer in view.
    const pending = new Map<number, Promise<string>>();
    // The deck's own fonts, as the library unpacked them: a snapshot in its sandbox can't use the ones it adds to this page
    const fonts = new Map<string, SlideFont>();
    async function renderPage(page: number) {
        checkCancelled(signal);
        const slide = visible[page - 1];
        if (!slide) throw new SlideError("invalid");
        let incomplete = false;
        const media = new Map<string, string>();
        const chartInstances: NonNullable<SlideRendererOptions["chartInstances"]> = new Set();
        const stopKeeping = keepFonts(fonts);
        const options: SlideRendererOptions = {
            chartInstances,
            externalMedia: "block",
            pdfjs: false,
            mediaUrlCache: media,
            onNodeError: () => {
                incomplete = true;
            },
        };
        let handle: ReturnType<typeof renderSlide>;
        try {
            handle = renderSlide(presentation, slide, options);
        } finally {
            stopKeeping();
        }
        // Charts initialize on the next animation frame, and only if the slide has real dimensions.
        // https://github.com/aiden0z/pptx-renderer/blob/v1.4.0/src/renderer/ChartRenderer.ts
        const stage = document.createElement("div");
        stage.inert = true;
        stage.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none;contain:layout style paint";
        try {
            stage.append(handle.element);
            document.body.append(stage);
            await handle.ready;
            checkCancelled(signal);
            if (incomplete) throw new SlideError("unsupported");
            // Freeze the completed chart before taking its picture. The first animation frame can be axes only.
            for (const chart of chartInstances) {
                chart.setOption({ animation: false });
                chart.getZr().flush();
            }
            return await snapshotSlide(handle.element, media, fonts.values());
        } finally {
            stage.remove();
            handle.dispose();
            for (const url of media.values()) URL.revokeObjectURL(url);
        }
    }
    return {
        width,
        height,
        count: visible.length,
        find(query) {
            if (!query.trim()) return [];
            return searchPresentation(presentation, query).flatMap(({ slideIndex, bounds }) => {
                const page = pageFor.get(presentation.slides[slideIndex]);
                return page ? [{ page, bounds }] : [];
            });
        },
        render(page) {
            let drawing = pending.get(page);
            if (!drawing) {
                drawing = renderPage(page).finally(() => pending.delete(page));
                pending.set(page, drawing);
            }
            return drawing;
        },
    };
}
