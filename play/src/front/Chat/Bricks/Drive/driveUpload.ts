import { openBrickChat } from "../BrickChat";
import { fitsDrive, loadDrive } from "./Drive";

export type UploadOutcome = "sent" | "full" | "failed";

/** One window remembers only the last incomplete selection. The picker returns new File objects on retry. */
export function createDriveUploader() {
    let batch: { key: string; sent: File[] } | undefined;
    return async function uploadToBrick(brickId: string, files: File[]): Promise<UploadOutcome> {
        const key = JSON.stringify([
            brickId,
            files.map((file) => [file.name, file.size, file.type, file.lastModified, file.webkitRelativePath]),
        ]);
        const earlier = batch?.key === key ? batch.sent : [];
        const current = { key, sent: [] as File[] };
        batch = current;
        if (await sameBytes(earlier, files)) current.sent.push(...files.slice(0, earlier.length));
        const result = await sendFiles(brickId, files.slice(current.sent.length), (file) => current.sent.push(file));
        if (result === "sent" && batch === current) batch = undefined;
        return result;
    };
}

/**
 * Two different files can share a name, a size and a time, so a file counts as already sent only when its bytes are the
 * same. One that can no longer be read does not count, and is sent again.
 */
async function sameBytes(sent: File[], files: File[]): Promise<boolean> {
    try {
        for (const [index, file] of sent.entries()) {
            // One pair in memory at a time
            // eslint-disable-next-line no-await-in-loop
            const [before, now] = await Promise.all([file.arrayBuffer(), files[index].arrayBuffer()]);
            const after = new Uint8Array(now);
            if (!new Uint8Array(before).every((byte, at) => byte === after[at])) return false;
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Upload: the files go into that Brick's chat, as if attached there, and so into the Drive. A full Drive takes nothing
 * new, so nothing is sent then. Orbit holds the same line whatever this says.
 */
async function sendFiles(brickId: string, files: File[], sent: (file: File) => void): Promise<UploadOutcome> {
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
            sent(file);
        }
        return "sent";
    } catch (error) {
        console.warn("Could not upload to a Brick", error);
        return "failed";
    }
}
