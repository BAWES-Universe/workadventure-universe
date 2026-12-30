import { createHash } from "node:crypto";
import path from "node:path";

// The names MapsManager gives the copies it keeps beside a room's file. A copy can be the only one of an edit: it is
// never served or changed on request, and replacing a folder from a ZIP leaves it in place.
export const RECOVERY_COPY =
    /\.wam\.(?:(?:replaced|unsaved)-[0-9a-f]{12,64}|history-\d{8}T\d{9}Z-[0-9a-f]{8}-[0-9a-f]{6})\.bak$/i;

/** The copies RoomHistory keeps of earlier versions. */
export function isHistoryCopy(key: string): boolean {
    return /\.wam\.history-\d{8}T\d{9}Z-[0-9a-f]{8}-[0-9a-f]{6}\.bak$/i.test(key);
}

/** Whether a key or path names a copy. The disk store also resolves "x.bak/" and "x.bak/." to "x.bak". */
export function isRecoveryCopy(key: string): boolean {
    return RECOVERY_COPY.test(path.posix.normalize(key).replace(/\/+$/, ""));
}

/** The same copy's name with a hash of its content in it, so that different contents never share a name. */
export function recoveryCopyNamedByContent(key: string, content: string): string {
    const name = path.posix.normalize(key).replace(/\/+$/, "");
    const hash = createHash("sha256")
        .update(`${path.posix.basename(name)}\0${content}`)
        .digest("hex");
    return name.replace(/[0-9a-f]{12,64}(?=\.bak$)/i, hash);
}
