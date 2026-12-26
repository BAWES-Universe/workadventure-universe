/**
 * The eyes of a Brick's tile (Living Bricks). Each character is one pixel of the original 32 × 32 front frame: "#" is the
 * Brick's own eye ink, "o" the white glint, "." leaves the body untouched. No pose reaches the bevel, the highlight line
 * or the silhouette, so a Brick looks like itself in every colour.
 */
export const BRICK_EYE_POSES: Record<string, string[]> = {
    original: ["o#", "##", "##", "##"],
    open: ["o##", "###", "###", "###", "###"],
    waiting: [".##.", "#o##", "####", "####", ".##."],
    happy: [".##.", "#..#", "#..#"],
    cheeky: ["...#", "####", ".##."],
    puzzled: ["o##", "###", "###", "###"],
    worried: ["..##", ".##.", "....", "o##.", "###.", "###."],
    unimpressed: ["####", ".o##", ".###"],
    annoyed: ["#...", ".###", "....", ".o##", ".###"],
    waving: ["..#.", ".###", "##.#", "#..."],
    focus: [".###", "##o#", "####", ".##."],
    squeeze: ["##..", ".###", "##.."],
    blink: ["###"],
};

/** The poses that look the other way round on the right eye. */
const MIRRORED = ["worried", "annoyed", "squeeze", "focus"];
/** One eye opens while the other winks. */
const WINKS = ["cheeky", "waving"];

export interface EyePen {
    fillStyle: string | CanvasGradient | CanvasPattern;
    fillRect(x: number, y: number, width: number, height: number): void;
}

/** Paint both eyes onto a body whose original eyes were already filled with the body colour. */
export function drawBrickEyes(ctx: EyePen, ink: string, expression: string, dx = 0, dy = 0, blink = false): void {
    const wink = WINKS.includes(expression);
    for (let side = 0; side < 2; side++) {
        const name = blink ? "blink" : wink && side === 0 ? "open" : expression;
        const pixels = BRICK_EYE_POSES[name] ?? BRICK_EYE_POSES.original;
        const width = pixels[0].length;
        const x = (side ? 19 : 10) - Math.floor((width - 1) / 2) + dx;
        const offset = name === "puzzled" ? (side ? -1 : 1) : 0;
        const y = Math.max(19, Math.min(27 - pixels.length, 24 - Math.ceil(pixels.length / 2) + dy + offset));
        const mirror = side === 1 && MIRRORED.includes(name);
        for (let i = 0; i < pixels.length; i++) {
            for (let j = 0; j < width; j++) {
                const mark = pixels[i][mirror ? width - 1 - j : j];
                if (mark === ".") continue;
                ctx.fillStyle = mark === "o" ? "#fff" : ink;
                ctx.fillRect(x + j, y + i, 1, 1);
            }
        }
    }
}
