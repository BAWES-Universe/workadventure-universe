import { beforeEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { badgeOfKind, bytesMatchKind, chatFileOpensInViewer, NO_BROWSER_VIEWER_KINDS } from "../fileKinds";
import { protectedSlides, readSlides } from "../slides";
import { snapshotSlide } from "../slidesFrame";
import { slideLabels } from "../slidesStrings";
import { WORD_PAGE_POLICY } from "../wordDocument";

const adapter = vi.hoisted(() => ({
    parseZip: vi.fn(),
    buildPresentation: vi.fn(),
    renderSlide: vi.fn(),
    searchPresentation: vi.fn(),
    RECOMMENDED_ZIP_LIMITS: Object.freeze({}),
}));
vi.mock("@aiden0z/pptx-renderer", () => adapter);

const generate = (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
const archive = () => new JSZip().file("ppt/presentation.xml", "<presentation/>");
const dispose = vi.fn();
const parts = () => ({
    charts: new Map<string, string>(),
    slides: new Map<string, string>(),
    slideLayouts: new Map<string, string>(),
    slideMasters: new Map<string, string>(),
});

beforeEach(() => {
    vi.clearAllMocks();
    adapter.parseZip.mockImplementation(() => Promise.resolve(parts()));
    adapter.buildPresentation.mockReturnValue({
        width: 960,
        height: 540,
        slides: [
            { index: 0, nodes: [] },
            { index: 1, hidden: true, nodes: [] },
            { index: 2, nodes: [] },
        ],
    });
    adapter.renderSlide.mockImplementation(() => ({
        element: document.createElement("div"),
        ready: Promise.resolve(),
        dispose,
    }));
});

describe("opening a deck", () => {
    it("routes PPTX to the local viewer and leaves other archives and old presentations alone", () => {
        expect(chatFileOpensInViewer("Winter.PPTX")).toBe(true);
        expect(NO_BROWSER_VIEWER_KINDS.has("slides")).toBe(true);
        expect(badgeOfKind("slides")).toMatchObject({ label: "PPTX", kindName: "PowerPoint" });
        expect(bytesMatchKind("slides", "a.pptx", Uint8Array.of(0x50, 0x4b, 3, 4))).toBe(true);
        expect(bytesMatchKind("slides", "a.pptx", new TextEncoder().encode("<html>"))).toBe(false);
        for (const name of ["a.ppt", "a.pptm", "a.zip"]) expect(chatFileOpensInViewer(name)).toBe(false);
    });

    it("distinguishes the named encryption stream from a renamed old file", async () => {
        const bytes = new Uint8Array(1024);
        bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        expect(protectedSlides(bytes.buffer)).toBe(false);
        bytes.set(
            Array.from("EncryptionInfo").flatMap((char) => [char.charCodeAt(0), 0]),
            512
        );
        await expect(readSlides(bytes.buffer)).rejects.toMatchObject({ reason: "password" });
        expect(slideLabels("fr-FR").failed).toBe("These slides can't open here");
        expect(slideLabels("en-US").password).toBe("The file has a password. Download it to open it on your device.");
        expect(slideLabels("ar-SA").password).toContain("كلمة مرور");
    });

    it("refuses a 10 KiB directory declaring 2 GiB before unpacking", async () => {
        const zip = archive();
        const comment = "x".repeat(10 * 1024 - (await generate(zip)).byteLength);
        const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", comment });
        expect(bytes.byteLength).toBe(10 * 1024);
        const directory = new DataView(bytes);
        for (let i = 0; i < bytes.byteLength - 46; i++) {
            if (directory.getUint32(i, true) === 0x02014b50) {
                directory.setUint32(i + 24, 2 ** 31, true);
                break;
            }
        }
        await expect(readSlides(bytes)).rejects.toMatchObject({ reason: "size" });
    });

    it("still checks the actual streams when the listing looks small", async () => {
        const bytes = await generate(archive());
        const view = new DataView(bytes);
        view.setUint32(22, 1, true);
        await expect(readSlides(bytes)).rejects.toThrow();
    });

    it("requests the ZIP limits, blocks external media, disables PDF and releases each drawing", async () => {
        const bytes = await generate(archive());
        const deck = await readSlides(bytes);
        expect(adapter.parseZip).toHaveBeenCalledWith(bytes, adapter.RECOMMENDED_ZIP_LIMITS);
        expect(deck.count).toBe(2);
        expect(adapter.renderSlide).not.toHaveBeenCalled();
        const element = document.createElement("div");
        adapter.renderSlide.mockReturnValueOnce({
            element,
            ready: Promise.resolve().then(() => expect(element.isConnected).toBe(true)),
            dispose,
        });
        const [text, thumb] = await Promise.all([deck.render(2), deck.render(2)]);
        expect(element.isConnected).toBe(false);
        expect(text).toBe(thumb);
        expect(text).toContain(WORD_PAGE_POLICY);
        expect(adapter.renderSlide).toHaveBeenCalledTimes(1);
        expect(adapter.renderSlide).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ index: 2 }),
            expect.objectContaining({ externalMedia: "block", pdfjs: false })
        );
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it("offers the translated unsupported state for a visible picture that needs the web", async () => {
        const rels = new Map([["web", { targetMode: "External" }]]);
        for (const picture of [{ blipLink: "web" }, { blipEmbed: "web" }]) {
            /* eslint-disable no-await-in-loop -- each deck is read with its own answer from the mock */
            adapter.buildPresentation.mockReturnValueOnce({
                width: 960,
                height: 540,
                slides: [{ rels, nodes: [{ nodeType: "picture", ...picture }] }],
            });
            await expect(readSlides(await generate(archive()))).rejects.toMatchObject({ reason: "unsupported" });
            /* eslint-enable no-await-in-loop */
        }
        expect(adapter.renderSlide).not.toHaveBeenCalled();
        expect(slideLabels("ar-SA").unsupported).toContain("نزّل الملف");
    });

    it("keeps embedded fallbacks, hidden pictures and ordinary text independent of external relationships", async () => {
        const rels = new Map([["web", { targetMode: "External" }]]);
        const nodes = [
            { nodeType: "picture", blipEmbed: "stored", blipLink: "web" },
            { nodeType: "picture", hidden: true, blipLink: "web" },
            { nodeType: "shape", text: "Image not found" },
        ];
        adapter.buildPresentation.mockReturnValueOnce({ width: 960, height: 540, slides: [{ rels, nodes }] });
        const deck = await readSlides(await generate(archive()));
        expect(deck.count).toBe(1);
        expect(adapter.renderSlide).not.toHaveBeenCalled();
    });

    it("retains a single row of category labels and settles charts before snapshotting", async () => {
        const ns = "http://schemas.openxmlformats.org/drawingml/2006/chart";
        const xml = `<c:multiLvlStrRef xmlns:c="${ns}"><c:multiLvlStrCache><c:lvl><c:pt idx="0"><c:v>عود</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>`;
        const charts = new Map([["ppt/charts/chart1.xml", xml]]);
        adapter.parseZip.mockResolvedValueOnce({ ...parts(), charts });
        const redraw = vi.fn();
        const chart = { setOption: vi.fn(), getZr: () => ({ flush: redraw }) };
        adapter.renderSlide.mockImplementationOnce((_presentation, _page, options) => {
            options.chartInstances.add(chart);
            return { element: document.createElement("div"), ready: Promise.resolve(), dispose };
        });
        const deck = await readSlides(await generate(archive()));
        expect(charts.get("ppt/charts/chart1.xml")).toContain("<c:strCache><c:pt");
        expect(charts.get("ppt/charts/chart1.xml")).toContain("عود");
        await deck.render(1);
        expect(chart.setOption).toHaveBeenCalledWith({ animation: false });
        expect(redraw).toHaveBeenCalledOnce();
    });

    it("filters hidden results and maps the visible slide positions", async () => {
        const deck = await readSlides(await generate(archive()));
        const bounds = { x: 5, y: 7, w: 75, h: 48 };
        adapter.searchPresentation.mockReturnValue([
            { slideIndex: 1, bounds },
            { slideIndex: 2, bounds },
        ]);
        expect(deck.find("عود")).toEqual([{ page: 2, bounds }]);
        expect(deck.find(" ")).toEqual([]);
    });

    it("takes hidden shapes out before the deck is read, so no search finds what is not shown", async () => {
        const shape = (name: string, hidden = "", more = "") =>
            `<p:sp><p:nvSpPr><p:cNvPr id="1" name="${name}"${hidden}/><p:nvPr>${more}</p:nvPr></p:nvSpPr></p:sp>`;
        const deck = (inside: string) =>
            `<p:sld xmlns:p="p"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="0" name="root" hidden="1"/></p:nvGrpSpPr>${inside}</p:spTree></p:cSld></p:sld>`;
        const files = parts();
        const hiddenGroup = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="g" hidden="true"/></p:nvGrpSpPr>${shape(
            "in hidden group"
        )}</p:grpSp>`;
        const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="g"/></p:nvGrpSpPr>${shape(
            "grouped",
            ' hidden="1"'
        )}${shape("beside")}</p:grpSp>`;
        files.slides.set("a", deck(shape("kept", ' hidden="0"') + shape("gone", ' hidden="1"') + hiddenGroup + group));
        files.slideLayouts.set("b", deck(shape("place", ' hidden="1"', "<p:ph/>") + shape("stamp", ' hidden="1"')));
        const untouched = deck(shape("plain"));
        files.slides.set("c", untouched.replace(' hidden="1"', ""));
        adapter.parseZip.mockResolvedValueOnce(files);
        await readSlides(await generate(archive()));
        const names = (xml = "") => Array.from(xml.matchAll(/name="([^"]+)"/g), (match) => match[1]);
        expect(names(files.slides.get("a"))).toEqual(["root", "kept", "g", "beside"]);
        expect(names(files.slideLayouts.get("b"))).toEqual(["root", "place"]);
        expect(files.slides.get("c")).toBe(untouched.replace(' hidden="1"', ""));
    });

    it("carries the deck's own fonts into a snapshot that uses them, and leaves the browser's FontFace as it was", async () => {
        class Browser {
            constructor(readonly family: string) {}
        }
        vi.stubGlobal("FontFace", Browser);
        const made = (family: string, size: number, weight = "400") =>
            new FontFace(family, new Uint8Array(size), { weight, style: "normal" });
        adapter.renderSlide.mockImplementation(() => {
            made("__pptx_embedded_1_0", 3);
            made("__pptx_embedded_1_0", 3, "700");
            made("__pptx_embedded_1_1", 3);
            made("__pptx_embedded_1_2", 5 * 1024 * 1024);
            made("Somebody else", 3);
            const element = document.createElement("div");
            element.innerHTML =
                '<span style="font-family: __pptx_embedded_1_0">A</span><span style="font-family: __pptx_embedded_1_2">B</span>';
            return { element, ready: Promise.resolve(), dispose };
        });
        const deck = await readSlides(await generate(archive()));
        const html = await deck.render(1);
        expect(FontFace).toBe(Browser);
        const rules = Array.from(html.matchAll(/@font-face\{font-family:"([^"]+)";font-weight:(\d+)/g), (m) => [
            m[1],
            m[2],
        ]);
        expect(rules).toEqual([
            ["__pptx_embedded_1_0", "400"],
            ["__pptx_embedded_1_0", "700"],
        ]);
        expect(html).toContain("src:url(data:font/ttf;base64,AAAA)");
        vi.unstubAllGlobals();
    });

    it("disposes the view if drawing is interrupted", async () => {
        const abort = new AbortController();
        const deck = await readSlides(await generate(archive()), abort.signal);
        const drawing = deck.render(1);
        abort.abort();
        await expect(drawing).rejects.toMatchObject({ name: "AbortError" });
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("leaves no active link, script, web image, frame or event in a snapshot", async () => {
        const drawing = document.createElement("div");
        drawing.innerHTML =
            '<a href="javascript:void(0)">Winter</a><img src="https://example.invalid/picture.png"><div style="background-image:url(https://example.invalid/external.png)">Fig</div><iframe></iframe><script>void(0)</script>';
        const label = document.createElement("span");
        label.textContent = "<img onerror>";
        drawing.append(label);
        const html = await snapshotSlide(drawing, new Map());
        const result = new DOMParser().parseFromString(html, "text/html");
        expect(result.body.textContent).toContain("Winter");
        expect(result.body.textContent).toContain("<img onerror>");
        expect(result.body.querySelector("script,iframe,[href],[src],[onerror]")).toBeNull();
        expect(html).not.toContain("example.invalid");
        expect(html).not.toContain("javascript:");
    });

    it("keeps local raster pictures, charts and SVG geometry", async () => {
        const page = document.createElement("div");
        const png = "data:image/png;base64,iVBORw0KGgo=";
        page.innerHTML = '<svg><rect width="10" height="10"/></svg><img src="' + png + '">';
        const canvas = document.createElement("canvas");
        canvas.toDataURL = () => png;
        page.append(canvas);
        const result = new DOMParser().parseFromString(await snapshotSlide(page, new Map()), "text/html");
        expect(result.querySelector("svg rect")).not.toBeNull();
        expect(Array.from(result.images, (image) => image.src)).toEqual([png, png]);
    });

    it("keeps English and Arabic copy and falls back to English", () => {
        expect(slideLabels("en-US").progress(2, 12)).toBe("Slide 2 of 12");
        expect(slideLabels("ar-SA").progress(2, 12)).toBe("الشريحة 2 من 12");
        expect(slideLabels("fr-FR").count(12)).toBe("12 slides");
        expect([1, 2, 3, 11].map(slideLabels("ar-SA").count)).toEqual([
            "شريحة واحدة",
            "شريحتان",
            "3 شرائح",
            "11 شريحة",
        ]);
    });
});

// Last: a language that was loaded stays loaded
describe("the words of the viewer", () => {
    it("are in every language the game has", async () => {
        const { loadLocaleAsync } = await import("../../../i18n/i18n-util.async");
        const { locales } = await import("../../../i18n/i18n-util");
        await Promise.all(locales.map((locale) => loadLocaleAsync(locale)));
        const english = slideLabels("en-US").unsupported;
        for (const locale of locales) {
            const words = slideLabels(locale);
            if (locale !== "en-US") expect(words.unsupported).not.toBe(english);
            for (const text of [words.slide(3), words.count(3), words.progress(3, 30)]) {
                expect(text).toContain("3");
                expect(text).not.toMatch(/[{}]/);
            }
        }
        expect(slideLabels("hsb-DE").count(5)).toBe("5 folijow");
    });
});
