import { bytesMatchKind } from "../fileKinds";
import { MAX_THUMB } from "./preview";

export const WIDTH = 740,
    HEIGHT = 444;

export function sheet(background = "#e9e5ef") {
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    return ctx;
}

export function imageOf(canvas: HTMLCanvasElement): string {
    for (const quality of [0.87, 0.69, 0.45, 0.25]) {
        const encoded = canvas.toDataURL("image/jpeg", quality);
        if (encoded.length < (MAX_THUMB * 4) / 3) return encoded;
    }
    throw new Error("large");
}

export async function drawImage(
    ctx: CanvasRenderingContext2D,
    blob: Blob,
    x = 0,
    y = 0,
    w = WIDTH,
    h = HEIGHT,
    thumb = false
) {
    const object = URL.createObjectURL(blob);
    const image = new Image();
    try {
        image.src = object;
        await image.decode();
        if (thumb && (image.naturalWidth > WIDTH || image.naturalHeight > HEIGHT)) throw new Error("large");
        const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
        const width = image.naturalWidth * scale,
            height = image.naturalHeight * scale;
        ctx.drawImage(image, x + (w - width) / 2, y + (h - height) / 2, width, height);
    } finally {
        URL.revokeObjectURL(object);
    }
}

export function rasterType(bytes: Uint8Array): string | undefined {
    const ext = ["jpeg", "png", "webp"].find((extension) => bytesMatchKind("image", "x." + extension, bytes));
    return ext && "image/" + ext;
}

/** Matrix thumbnails and first-page responses are hints only. Read and redraw their pixels, never use their URL in a card. */
export async function thumbImage(blob: Blob) {
    if (!blob.size || blob.size > MAX_THUMB) return undefined;
    const type = rasterType(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
    if (!type) return undefined;
    const ctx = sheet();
    await drawImage(ctx, blob.slice(0, blob.size, type), 0, 0, WIDTH, HEIGHT, true);
    return imageOf(ctx.canvas);
}

/** Words a person or a Brick typed (notes, plain text) are drawn on the chat's own dark, not on paper. */
export const NOTE_PAPER = "#211d30";
export const NOTE_INK = "#efebfa";

export function textPage(text: string, code = false, font = "sans-serif", note = false) {
    const ctx = sheet(code ? "#181528" : note ? NOTE_PAPER : "#fff");
    ctx.fillStyle = code ? "#dfccff" : note ? NOTE_INK : "#221d31";
    ctx.font = "30px " + (code ? "monospace" : font);
    let y = 55;
    for (const raw of text.slice(0, 1800).split(/\r?\n/)) {
        const rtl = /^[^a-zA-Z]*[\u0590-\u08ff]/.test(raw);
        ctx.direction = rtl ? "rtl" : "ltr";
        ctx.textAlign = rtl ? "right" : "left";
        let line = "";
        for (const char of raw) {
            if (ctx.measureText(line + char).width > WIDTH - 68) {
                ctx.fillText(line, rtl ? WIDTH - 34 : 34, y);
                y += 42;
                if (y > HEIGHT) break;
                line = "";
            }
            line += char;
        }
        if (y > HEIGHT) break;
        ctx.fillText(line, rtl ? WIDTH - 34 : 34, y);
        y += 42;
    }
    return imageOf(ctx.canvas);
}
