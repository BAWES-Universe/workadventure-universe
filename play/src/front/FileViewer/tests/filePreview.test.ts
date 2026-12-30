import { afterEach, describe, expect, it, vi } from "vitest";
import {
    allowedFile,
    byteLimit,
    cappedBlob,
    detailsOf,
    forgetPreviews,
    queuePreview,
    reasonLabel,
} from "../preview/preview";
import { rasterType } from "../preview/canvas";
import { noteText, renderFile } from "../preview/render";

afterEach(forgetPreviews);
describe("one local file preview", () => {
    it("only reads local blobs and the uploader", () => {
        const here = "https://play.example/chat";
        const allowed = (url: string) => allowedFile(url, "https://files.example", here);
        expect(allowed("blob:https://play.example/random")).toBe(true);
        expect(allowed("https://files.example/chat-file/test")).toBe(true);
        expect(allowed("https://files.example.invalid/test")).toBe(false);
        expect(allowed("blob:https://elsewhere.example/test")).toBe(false);
        expect(allowed("data:text/html,hello")).toBe(false);
    });
    it("keeps the plain-language states and the first line in either direction", () => {
        expect(reasonLabel("password", "en-US")).toBe("Needs its password");
        expect(reasonLabel("empty", "ar-SA")).toBe("ملف فارغ");
        expect(reasonLabel("large", "ar-SA")).toBe("اضغط للتحميل");
        expect(detailsOf("item.pdf", { unit: "page", count: 2 }, "en-US")).toBe("PDF · 2 pages");
        expect(detailsOf("a.webm", { duration: 67 }, "en-US")).toBe("Video · 1:07");
        expect(noteText("eml", "From: Nour\r\nSubject: Lunch\r\n\r\n<p>Hidden</p>")).toBe("Lunch\nNour");
        expect(noteText("ics", "DTSTART:20261231T130000Z\nSUMMARY:منيو")).toBe("2026-12-31  13:00\nمنيو");
        expect(noteText("vcf", "FN:نورة")).toBe("نورة");
    });
    it("counts actual response bytes, even when size was not declared", async () => {
        expect(byteLimit(true)).toBe(6 * 1024 * 1024);
        expect(byteLimit(false)).toBe(20 * 1024 * 1024);
        const cancel = vi.fn();
        const tooMuch = {
            ok: true,
            headers: new Headers(),
            body: { getReader: () => ({ cancel, read: () => Promise.resolve({ value: new Uint8Array(21) }) }) },
        } as unknown as Response;
        expect(await cappedBlob(tooMuch, 20)).toBeUndefined();
        expect(cancel).toHaveBeenCalledOnce();
    });
    it("skips offscreen jobs, shares one draw and never draws two at once", async () => {
        let concurrent = 0,
            peak = 0;
        const draw = vi.fn(async () => {
            concurrent++;
            peak = Math.max(peak, concurrent);
            await Promise.resolve();
            concurrent--;
            return { picture: "pixels" };
        });
        await Promise.all([
            queuePreview("a", () => true, draw),
            queuePreview("a", () => true, draw),
            queuePreview("b", () => false, draw),
            queuePreview("c", () => true, draw),
        ]);
        expect(draw).toHaveBeenCalledTimes(2);
        expect(peak).toBe(1);
    });
    it.each(["queued", "reading"])("retries for a visible row when the tile leaves while %s", async (phase) => {
        let visible = true;
        let start!: () => void;
        const started = new Promise<void>((resolve) => {
            start = resolve;
        });
        let stop!: () => void;
        const reading = new Promise<never>((_, reject) => {
            stop = () => reject(new Error("cancelled"));
        });
        const first = queuePreview(
            "same",
            () => visible,
            () => {
                start();
                return reading;
            }
        );
        if (phase === "reading") await started;
        const draw = vi.fn(() => Promise.resolve({ picture: "row" }));
        const second = queuePreview("same", () => true, draw);
        const third = queuePreview("same", () => true, draw);
        visible = false;
        if (phase === "reading") stop();
        expect(await first).toEqual({});
        expect(await second).toEqual({ picture: "row" });
        expect(await third).toEqual({ picture: "row" });
        expect(draw).toHaveBeenCalledTimes(1);
    });
    it("never mistakes a web page for a raster thumbnail", () => {
        expect(rasterType(new TextEncoder().encode("<svg></svg>"))).toBeUndefined();
        expect(rasterType(new Uint8Array([255, 216, 255]))).toBe("image/jpeg");
    });
    it("distinguishes empty, broken, protected, wrongly named and unsupported files", async () => {
        const inspect = (name: string, bytes: number[]) =>
            renderFile({
                size: bytes.length,
                name,
                arrayBuffer: () => Promise.resolve(Uint8Array.from(bytes).buffer),
            } as File);
        expect(await inspect("Empty.pdf", [])).toEqual({ reason: "empty" });
        expect(await inspect("Wrong.png", [1, 2, 3])).toEqual({ reason: "damaged" });
        expect(await inspect("Broken.docx", [9])).toEqual({ reason: "damaged" });
        expect(await inspect("Locked.zip", [80, 75, 3, 4, 0, 0, 1, 0])).toEqual({ reason: "password" });
        expect(await inspect("setup.exe", [77, 90])).toEqual({ reason: "unknown" });
    });
});
