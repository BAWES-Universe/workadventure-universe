import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ fillText: vi.fn(), fillRect: vi.fn(), canvas: {} }));
vi.mock("../preview/canvas", () => ({
    WIDTH: 740,
    HEIGHT: 444,
    sheet: () => ctx,
    imageOf: () => "data:image/jpeg;base64,AA==",
    drawImage: vi.fn(),
    textPage: (words: string) => words,
    rasterType: vi.fn(),
}));

import { audio, MAX_WAVE_SECONDS } from "../preview/media";
import { archive } from "../preview/documents";

describe("the wave of a song", () => {
    const decode = vi.fn(() => Promise.resolve({ duration: 60, getChannelData: () => new Float32Array([0, 0.5, 1]) }));
    let length: number | undefined;
    beforeEach(() => {
        decode.mockClear();
        vi.stubGlobal(
            "OfflineAudioContext",
            class {
                decodeAudioData = decode;
            }
        );
        URL.createObjectURL = () => "blob:https://play.test/song";
        URL.revokeObjectURL = () => undefined;
        // jsdom loads no media: the element answers as a browser would
        vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
        vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (this: HTMLMediaElement) {
            Object.defineProperty(this, "duration", { value: length });
            queueMicrotask(() => this.dispatchEvent(new Event(length === undefined ? "error" : "loadedmetadata")));
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });
    const read = () => audio(new Blob(["x"]), new ArrayBuffer(16));

    it("is drawn for a song", async () => {
        length = 200;
        expect(await read()).toMatchObject({ duration: 60, picture: expect.any(String) as string });
        expect(decode).toHaveBeenCalledOnce();
    });
    it.each([MAX_WAVE_SECONDS + 1, Infinity])(
        "is never decoded for a small file that is %s seconds long",
        async (long) => {
            length = long;
            expect(await read()).toMatchObject({ duration: long, picture: expect.any(String) as string });
            expect(decode).not.toHaveBeenCalled();
        }
    );
    it("is not tried for a file no player reads", async () => {
        length = undefined;
        await expect(read()).rejects.toThrow();
        expect(decode).not.toHaveBeenCalled();
    });
});

describe("the words of a document without a picture of its own", () => {
    it("come out at once, also from a file made only of opening brackets", async () => {
        const { default: JSZip } = await import("jszip");
        const zip = (xml: string) =>
            new JSZip().file("content.xml", xml).generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
        expect(await archive(await zip("<text:p>Hello</text:p><text:p>there</text:p>"), "odt")).toEqual({
            picture: "Hello there",
        });
        const start = performance.now();
        await archive(await zip("<".repeat(50000)), "odt");
        expect(performance.now() - start).toBeLessThan(1000);
    });
});
