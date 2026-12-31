import { openBrickChat } from "../BrickChat";
import { fitsDrive, loadDrive } from "./Drive";

export type UploadOutcome = "sent" | "full" | "failed";

/** One window remembers only the last incomplete selection. The picker returns new File objects on retry. */
export function createDriveUploader() {
    let batch: { key: string; sent: number } | undefined;
    return async function uploadToBrick(brickId: string, files: File[]): Promise<UploadOutcome> {
        const key = JSON.stringify([
            brickId,
            files.map((file) => [file.name, file.size, file.type, file.lastModified, file.webkitRelativePath]),
        ]);
        const current = batch?.key === key ? batch : { key, sent: 0 };
        batch = current;
        const result = await sendFiles(brickId, files.slice(current.sent), () => current.sent++);
        if (result === "sent" && batch === current) batch = undefined;
        return result;
    };
}

/**
 * Upload: the files go into that Brick's chat, as if attached there, and so into the Drive. A full Drive takes nothing
 * new, so nothing is sent then. Orbit holds the same line whatever this says.
 */
async function sendFiles(brickId: string, files: File[], sent: () => void): Promise<UploadOutcome> {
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
            sent();
        }
        return "sent";
    } catch (error) {
        console.warn("Could not upload to a Brick", error);
        return "failed";
    }
}
