import { describe, expect, it } from "vitest";
import { imageSize, sameImageSize } from "../src/ImageSize";

function bytes(length: number, write: (view: DataView, all: Uint8Array) => void): Uint8Array {
    const all = new Uint8Array(length);
    write(new DataView(all.buffer), all);
    return all;
}
const text = (all: Uint8Array, offset: number, value: string) =>
    all.set(
        [...value].map((char) => char.charCodeAt(0)),
        offset
    );

const png = (width: number, height: number) =>
    bytes(32, (view, all) => {
        text(all, 1, "PNG");
        view.setUint32(16, width);
        view.setUint32(20, height);
    });
const jpeg = (width: number, height: number) =>
    bytes(24, (view, all) => {
        all.set([0xff, 0xd8, 0xff, 0xe0], 0);
        view.setUint16(4, 4);
        all.set([0xff, 0xc0], 8);
        view.setUint16(10, 11);
        view.setUint16(13, height);
        view.setUint16(15, width);
    });
const webp = (format: string, write: (view: DataView) => void) =>
    bytes(32, (view, all) => {
        text(all, 0, "RIFF");
        text(all, 8, "WEBP");
        text(all, 12, format);
        write(view);
    });

describe("imageSize", () => {
    it("reads PNG, JPEG and the three kinds of WebP", () => {
        expect(imageSize(png(64, 96))).toMatchObject({ width: 64, height: 96 });
        expect(imageSize(jpeg(300, 200))).toMatchObject({ width: 300, height: 200 });
        expect(
            imageSize(
                webp("VP8 ", (view) => {
                    view.setUint16(26, 40, true);
                    view.setUint16(28, 50, true);
                })
            )
        ).toMatchObject({ width: 40, height: 50 });
        expect(imageSize(webp("VP8L", (view) => view.setUint32(21, 39 | (49 << 14), true)))).toMatchObject({
            width: 40,
            height: 50,
        });
        expect(
            imageSize(
                webp("VP8X", (view) => {
                    view.setUint8(24, 39);
                    view.setUint8(27, 49);
                })
            )
        ).toMatchObject({ width: 40, height: 50 });
    });

    it("has no size for anything else", () => {
        expect(imageSize(new Uint8Array(0))).toBeUndefined();
        expect(imageSize(new TextEncoder().encode("<svg width='64' height='64'></svg>"))).toBeUndefined();
    });

    it("takes a new picture only when it is as big as the old one", () => {
        expect(sameImageSize(png(64, 64), png(64, 64))).toBe(true);
        expect(sameImageSize(png(64, 64), png(64, 65))).toBe(false);
        expect(sameImageSize(png(64, 96), png(96, 64))).toBe(false);
        // A phone photo is stored on its side and shown upright
        expect(sameImageSize(png(64, 96), jpeg(96, 64))).toBe(true);
        expect(sameImageSize(png(64, 64), new Uint8Array(0))).toBe(false);
    });
});
