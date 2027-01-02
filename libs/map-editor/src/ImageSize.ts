/**
 * The pixel size of a PNG, JPEG or WebP picture, read from its first bytes: a replaced picture must have the size of
 * the one it takes the place of, so that nothing on the map shifts or gets blocked. Undefined for anything else.
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number; jpeg: boolean } | undefined {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
    const size = (width: number, height: number, jpeg = false) =>
        width > 0 && height > 0 ? { width, height, jpeg } : undefined;

    if (bytes.length >= 24 && text(1, 3) === "PNG") {
        return size(view.getUint32(16), view.getUint32(20));
    }
    if (bytes.length >= 30 && text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
        const format = text(12, 4);
        if (format === "VP8 ") {
            return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
        }
        if (format === "VP8L") {
            const packed = view.getUint32(21, true);
            return size((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
        }
        if (format === "VP8X") {
            return size(1 + (view.getUint32(24, true) & 0xffffff), 1 + ((view.getUint32(26, true) >>> 8) & 0xffffff));
        }
        return undefined;
    }
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        // JPEG: walk its segments to the one that carries the frame's size
        let offset = 2;
        while (offset + 9 < bytes.length) {
            if (bytes[offset] !== 0xff) return undefined;
            const marker = bytes[offset + 1];
            if (marker === 0xff) {
                offset++;
                continue;
            }
            // SOF0 to SOF15, without the three markers in that range that are not frames
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                return size(view.getUint16(offset + 7), view.getUint16(offset + 5), true);
            }
            offset += 2 + view.getUint16(offset + 2);
        }
    }
    return undefined;
}

/** Whether a new picture fits where the old one was. A photo may be stored turned a quarter and shown upright. */
export function sameImageSize(before: Uint8Array, after: Uint8Array): boolean {
    const a = imageSize(before);
    const b = imageSize(after);
    if (!a || !b) return false;
    if (a.width === b.width && a.height === b.height) return true;
    return (a.jpeg || b.jpeg) && a.width === b.height && a.height === b.width;
}
