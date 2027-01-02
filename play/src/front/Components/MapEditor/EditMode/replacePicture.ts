import { v4 as uuidv4 } from "uuid";
import type { ReplaceCustomEntityPictureMessage } from "@workadventure/messages";

/** A new picture for one picture of an upload, under a file name of its own so nothing cached stands in for it. */
export function replaceMessage(id: string, file: Uint8Array, fileName: string): ReplaceCustomEntityPictureMessage {
    return { id, file, imagePath: `${uuidv4()}-${fileName}` };
}

/** The file name a picture's address ends in, without the id put before it when it was saved. */
export function fileNameOf(imageUrl: string): string {
    const last = new URL(imageUrl, "http://localhost").pathname.split("/").pop() ?? "picture.png";
    let name = last;
    try {
        name = decodeURIComponent(last);
    } catch {
        // Kept as it is written
    }
    return name.replace(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-)+/i, "");
}
