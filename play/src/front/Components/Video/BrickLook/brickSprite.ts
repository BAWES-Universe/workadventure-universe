import type { BrickLook } from "../../../Chat/Bricks/Brick";
import { drawBrickEyes } from "./brickEyes";

/**
 * A Brick's real picture, read from the same sheet the map draws (Living Bricks): the front standing frame, 32 × 32 at
 * (32, 0) of the 96 × 128 sheet. Nothing is redrawn: the eyes are cleared to the body colour and painted again, and the
 * resting pose paints back exactly the pixels that were cleared.
 */
export interface BrickSprite {
    /** The body with the eyes cleared, no shadow. */
    body: HTMLCanvasElement;
    /** The shadow row, kept apart so it stays on the ground when the body hops. */
    shadow: HTMLCanvasElement;
    /** The body with the current eyes: what is drawn. */
    canvas: HTMLCanvasElement;
    /** The Brick's own eye colour. */
    ink: string;
    poseKey: string | null;
}

export const BRICK_FRAME_X = 32;
export const BRICK_FRAME_SIZE = 32;
/** The eyes: two rectangles of 2 × 4 pixels. */
export const EYE_BOXES: ReadonlyArray<readonly [number, number, number, number]> = [
    [10, 22, 2, 4],
    [19, 22, 2, 4],
];
/** Where the body colour and the eye ink are read from. */
const BODY_PIXEL = [15, 23] as const;
const INK_PIXEL = [3, 12] as const;

export function brickSheetUrl(look: BrickLook): string {
    return `/resources/characters/bricks/${look}.png`;
}

function surface(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = BRICK_FRAME_SIZE;
    return canvas;
}

/** `rgb(r,g,b)` of one pixel of a 32-wide RGBA frame. */
export function colourAt(data: ArrayLike<number>, [x, y]: readonly [number, number]): string {
    const i = 4 * (y * BRICK_FRAME_SIZE + x);
    return `rgb(${data[i]},${data[i + 1]},${data[i + 2]})`;
}

export function eyeInk(data: ArrayLike<number>): string {
    return colourAt(data, INK_PIXEL);
}

export function bodyColour(data: ArrayLike<number>): string {
    return colourAt(data, BODY_PIXEL);
}

function loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`Could not load ${url}`));
        image.src = url;
    });
}

const sprites = new Map<BrickLook, Promise<BrickSprite>>();

/** The sprite of a Brick look, loaded once. A failure is not kept, so the next tile tries again. */
export function loadBrickSprite(look: BrickLook): Promise<BrickSprite> {
    let sprite = sprites.get(look);
    if (!sprite) {
        sprite = loadImage(brickSheetUrl(look)).then(prepareSprite);
        sprites.set(look, sprite);
        sprite.catch(() => sprites.delete(look));
    }
    return sprite;
}

export function prepareSprite(sheet: HTMLImageElement): BrickSprite {
    if (sheet.naturalWidth !== 96 || sheet.naturalHeight !== 128) {
        throw new Error("A Brick sheet is 96 × 128");
    }
    const body = surface();
    const g = body.getContext("2d", { willReadFrequently: true });
    if (!g) throw new Error("No 2D canvas");
    g.drawImage(sheet, BRICK_FRAME_X, 0, BRICK_FRAME_SIZE, BRICK_FRAME_SIZE, 0, 0, BRICK_FRAME_SIZE, BRICK_FRAME_SIZE);
    const original = g.getImageData(0, 0, BRICK_FRAME_SIZE, BRICK_FRAME_SIZE).data;
    const ink = eyeInk(original);
    // The ground: the whole bottom row, and the one translucent pixel at its corner
    const shadow = surface();
    const sg = shadow.getContext("2d");
    if (!sg) throw new Error("No 2D canvas");
    sg.drawImage(body, 0, 31, 32, 1, 0, 31, 32, 1);
    sg.drawImage(body, 28, 30, 1, 1, 28, 30, 1, 1);
    g.clearRect(0, 31, 32, 1);
    g.clearRect(28, 30, 1, 1);
    g.fillStyle = bodyColour(original);
    for (const [x, y, width, height] of EYE_BOXES) g.fillRect(x, y, width, height);
    const sprite: BrickSprite = { body, shadow, canvas: surface(), ink, poseKey: null };
    // The resting pose must give back the source frame exactly, or the tile keeps the Woka picture
    const check = surface().getContext("2d", { willReadFrequently: true });
    if (!check) throw new Error("No 2D canvas");
    check.drawImage(shadow, 0, 0);
    check.drawImage(faceTexture(sprite, { face: "original", dx: 0, dy: 0, blink: false }), 0, 0);
    const rebuilt = check.getImageData(0, 0, BRICK_FRAME_SIZE, BRICK_FRAME_SIZE).data;
    for (let i = 0; i < original.length; i++) {
        if (original[i] !== rebuilt[i]) throw new Error("The resting Brick differs from its sheet");
    }
    return sprite;
}

/** The body with these eyes, drawn once and kept until the eyes change. */
export function faceTexture(
    sprite: BrickSprite,
    pose: { face: string; dx: number; dy: number; blink: boolean }
): HTMLCanvasElement {
    const key = [pose.face, pose.dx, pose.dy, pose.blink].join("/");
    if (sprite.poseKey !== key) {
        const g = sprite.canvas.getContext("2d");
        if (g) {
            g.clearRect(0, 0, BRICK_FRAME_SIZE, BRICK_FRAME_SIZE);
            g.drawImage(sprite.body, 0, 0);
            drawBrickEyes(g, sprite.ink, pose.face, pose.dx, pose.dy, pose.blink);
            sprite.poseKey = key;
        }
    }
    return sprite.canvas;
}
