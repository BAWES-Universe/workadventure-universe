import { openBrickChat } from "../BrickChat";
import { fitsDrive, loadDrive } from "./Drive";

export type UploadOutcome = "sent" | "full" | "failed";

/**
 * Upload: the files go into that Brick's chat, as if attached there, and so into the Drive. A full Drive takes nothing
 * new, so nothing is sent then. Orbit holds the same line whatever this says.
 */
export async function uploadToBrick(brickId: string, files: File[]): Promise<UploadOutcome> {
    try {
        const drive = await loadDrive().catch(() => undefined);
        const bytes = files.reduce((total, file) => total + file.size, 0);
        if (drive && !fitsDrive(drive, bytes)) return "full";
        const room = await openBrickChat(brickId);
        if (!room || !("sendFileOrThrow" in room)) return "failed";
        const send = room.sendFileOrThrow as (file: File) => Promise<void>;
        for (const file of files) {
            // One after the other, as the chat's own attachments go
            // eslint-disable-next-line no-await-in-loop
            await send.call(room, file);
        }
        return "sent";
    } catch (error) {
        console.warn("Could not upload to a Brick", error);
        return "failed";
    }
}
