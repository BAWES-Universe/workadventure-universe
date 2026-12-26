// Which emoji this device can draw: an emoji its font doesn't have shows as an empty box, or as its parts side by
// side, so those are not offered. The same checks as the picker the chat used before (emoji-picker-element).

export const EMOJI_FONT =
    '"Twemoji Mozilla","Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji","EmojiOne Color","Android Emoji",sans-serif';

/** One emoji that came with each release, newest first. */
const RELEASES: [string, number][] = [
    ["🫫", 18],
    ["🫪", 17],
    ["🫩", 16],
    ["🫨", 15.1],
    ["🫠", 14],
    ["🥲", 13.1],
    ["🥻", 12.1],
    ["🥰", 11],
    ["🤩", 5],
    ["🤣", 3],
    ["😀", 1],
];

/** True when the emoji comes out in its own colours: the same pixel whatever ink it is written with, and not black. */
function drawnInColour(context: CanvasRenderingContext2D, emoji: string): boolean {
    const pixel = (ink: string) => {
        context.clearRect(0, 0, 100, 100);
        context.fillStyle = ink;
        context.fillText(emoji, 0, 0);
        return context.getImageData(0, 0, 1, 1).data.join(",");
    };
    const black = pixel("#000");
    return black === pixel("#fff") && !black.startsWith("0,0,0,");
}

export interface EmojiSupport {
    /** The newest emoji release the device's font draws. */
    version: number;
    /** False for a joined emoji (a family, a heart on fire) that this device shows as separate pieces. */
    joins: (emoji: string) => boolean;
}

const EVERYTHING: EmojiSupport = { version: Infinity, joins: () => true };

export function detectEmojiSupport(): EmojiSupport {
    try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return EVERYTHING;
        context.textBaseline = "top";
        context.font = `100px ${EMOJI_FONT}`;
        context.scale(0.01, 0.01);
        const release = RELEASES.find(([emoji]) => drawnInColour(context, emoji));
        // Nothing recognised (no colour font, or a browser that hides the canvas): better to offer everything.
        if (!release) return EVERYTHING;
        const single = context.measureText("😀").width;
        return {
            version: release[1],
            joins: (emoji) => !emoji.includes("\u200D") || context.measureText(emoji).width < single * 1.5,
        };
    } catch {
        return EVERYTHING;
    }
}
