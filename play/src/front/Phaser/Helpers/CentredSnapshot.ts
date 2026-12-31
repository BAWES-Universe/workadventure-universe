/** Fainter than this is not part of the drawing. */
const VISIBLE_ALPHA = 8;

/**
 * How far to move a picture sideways so what is drawn in it sits in the middle (#995): a Woka's art can sit to one side
 * of its frame. Whole pixels, so pixel art stays sharp; 0 for an empty picture.
 */
export function centringShift(pixels: Uint8ClampedArray, width: number, height: number): number {
    let left = width;
    let right = -1;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            if (pixels[(y * width + x) * 4 + 3] <= VISIBLE_ALPHA) continue;
            if (x < left) left = x;
            if (x > right) right = x;
        }
    }
    if (right < 0) return 0;
    return Math.round((width - 1 - right - left) / 2);
}

/** A snapshot with its drawing centred from side to side; as it was when it can't be read or already is. */
export function centredSnapshot(image: HTMLImageElement): string {
    try {
        const { width, height } = image;
        if (!width || !height) return image.src;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) return image.src;
        context.drawImage(image, 0, 0);
        const shift = centringShift(context.getImageData(0, 0, width, height).data, width, height);
        if (shift === 0) return image.src;
        context.clearRect(0, 0, width, height);
        context.drawImage(image, shift, 0);
        return canvas.toDataURL("image/png");
    } catch (error) {
        console.warn("Could not centre a picture", error);
        return image.src;
    }
}
