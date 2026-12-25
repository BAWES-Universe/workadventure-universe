import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BRICK_LOOKS } from "../../../../Chat/Bricks/Brick";
import { BRICK_EYE_POSES, drawBrickEyes, type EyePen } from "../brickEyes";
import { BRICK_FRAME_X, EYE_BOXES, bodyColour, eyeInk } from "../brickSprite";

/** The real sheets the map draws: 96 × 128, 8-bit RGBA PNGs. */
const SHEETS = join(__dirname, "../../../../../../public/resources/characters/bricks");

function readFrame(look: string): Uint8Array {
    const file = readFileSync(join(SHEETS, `${look}.png`));
    let at = 8;
    let width = 0;
    const parts: Buffer[] = [];
    while (at < file.length) {
        const length = file.readUInt32BE(at);
        const type = file.subarray(at + 4, at + 8).toString("latin1");
        const data = file.subarray(at + 8, at + 8 + length);
        if (type === "IHDR") width = data.readUInt32BE(0);
        if (type === "IDAT") parts.push(data);
        at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(parts));
    const stride = width * 4;
    const pixels = new Uint8Array(stride * 128);
    for (let y = 0; y < 128; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const value = raw[y * (stride + 1) + 1 + x];
            const left = x >= 4 ? pixels[y * stride + x - 4] : 0;
            const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
            const upLeft = y > 0 && x >= 4 ? pixels[(y - 1) * stride + x - 4] : 0;
            let predicted = 0;
            if (filter === 1) predicted = left;
            else if (filter === 2) predicted = up;
            else if (filter === 3) predicted = (left + up) >> 1;
            else if (filter === 4) {
                const p = left + up - upLeft;
                const pa = Math.abs(p - left);
                const pb = Math.abs(p - up);
                const pc = Math.abs(p - upLeft);
                predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
            }
            pixels[y * stride + x] = (value + predicted) & 255;
        }
    }
    // The front standing frame: 32 × 32 at (32, 0)
    const frame = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32 * 4; x++) frame[y * 128 + x] = pixels[y * stride + BRICK_FRAME_X * 4 + x];
    }
    return frame;
}

/** A pen that paints on a 32 × 32 RGBA frame, so the eyes can be compared with the real pixels. */
function penOn(frame: Uint8Array): EyePen {
    let colour = [0, 0, 0];
    return {
        set fillStyle(value: string | CanvasGradient | CanvasPattern) {
            const text = typeof value === "string" ? value : "";
            colour = text === "#fff" ? [255, 255, 255] : (text.match(/\d+/g) ?? []).map(Number);
        },
        get fillStyle() {
            return "";
        },
        fillRect(x: number, y: number, width: number, height: number) {
            for (let j = 0; j < height; j++) {
                for (let i = 0; i < width; i++) {
                    const at = 4 * ((y + j) * 32 + x + i);
                    frame.set([...colour, 255], at);
                }
            }
        },
    } as EyePen;
}

describe("the Brick's eyes", () => {
    it.each(BRICK_LOOKS)("gives back the exact pixels of the %s sheet at rest", (look) => {
        const source = readFrame(look);
        const frame = source.slice();
        // The eyes cleared to the body colour, as the tile does
        const pen = penOn(frame);
        pen.fillStyle = bodyColour(source);
        for (const [x, y, width, height] of EYE_BOXES) pen.fillRect(x, y, width, height);
        expect(frame).not.toEqual(source);
        drawBrickEyes(pen, eyeInk(source), "original");
        expect(frame).toEqual(source);
    });

    it("keeps every pose inside the eye area, so the bevel, highlight and silhouette are never touched", () => {
        for (const [name] of Object.entries(BRICK_EYE_POSES)) {
            for (const dx of [-2, 0, 2]) {
                for (const dy of [-2, -1, 0, 1]) {
                    const painted: Array<[number, number]> = [];
                    const pen = {
                        fillStyle: "",
                        fillRect: (x: number, y: number) => painted.push([x, y]),
                    };
                    drawBrickEyes(pen, "#000", name, dx, dy, false);
                    for (const [x, y] of painted) {
                        expect(y).toBeGreaterThanOrEqual(19);
                        expect(y).toBeLessThanOrEqual(26);
                        expect(x).toBeGreaterThanOrEqual(6);
                        expect(x).toBeLessThanOrEqual(24);
                    }
                }
            }
        }
    });

    it("winks with one eye on a cheeky or waving face", () => {
        const left = (name: string) => {
            const xs: number[] = [];
            drawBrickEyes({ fillStyle: "", fillRect: (x: number) => xs.push(x) }, "#000", name);
            return xs.filter((x) => x < 16).length;
        };
        expect(left("cheeky")).not.toBe(left("happy"));
    });
});
