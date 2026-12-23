// Files attached and not sent when the conversation screen leaves for the map: its message box goes, and the next box
// of the same chat takes them. A chat that keeps no draft hands over its typed words the same way. An upload that box
// still had under way and that fails afterwards is handed over too, with why it failed.
// Kept in memory only, and never sent by itself.
import type { UploadFailure } from "../Components/Room/UploadFailure";
import type { UnsentVoiceNote } from "../VoiceNote/VoiceNote";

export interface Unsent {
    files: File[];
    words: string;
    /** A voice note not sent from the recorder, or whose upload failed: it goes back in the recorder. */
    note?: UnsentVoiceNote;
    /** Why the upload of these failed. */
    failure?: UploadFailure;
}

/** Given to a box that closed with the screen: what it was still sending, when that fails. */
export type HandBack = (failed: Pick<Unsent, "files" | "note" | "failure">) => void;

let carryingFrom: { roomId: string; onHeld?: () => void } | undefined;
let carried: (Unsent & { roomId: string }) | undefined;
const boxes = new Set<{ roomId: string; take: () => void }>();

/** `onHeld` is told when the closing box did hold something, then or once an upload of its own failed. */
export function carryUnsentOf(roomId: string, onHeld?: () => void): void {
    carryingFrom = { roomId, onHeld };
}

/**
 * A closing message box hands over what it still holds, when it was asked to. `takeNote` empties its recorder, when
 * that holds a note: it is only called when the note is handed over.
 */
export function leaveUnsent(
    roomId: string,
    files: File[],
    words = "",
    takeNote?: () => Promise<UnsentVoiceNote | undefined>
): HandBack | undefined {
    if (carryingFrom?.roomId !== roomId) return undefined;
    const { onHeld } = carryingFrom;
    carryingFrom = undefined;
    carried = files.length > 0 || words ? { roomId, files, words } : undefined;
    const add: HandBack = (more) => {
        const held = carried?.roomId === roomId ? carried : { roomId, files: [], words: "" };
        carried = { ...held, ...more, files: [...held.files, ...more.files] };
        boxes.forEach((box) => {
            if (box.roomId === roomId) box.take();
        });
    };
    if (carried || takeNote) onHeld?.();
    // A note still being recorded takes a moment to finish, so it follows the rest
    takeNote?.()
        .then((note) => {
            if (note) add({ files: [], note });
        })
        .catch((error) => console.error(error));
    return (failed) => {
        add(failed);
        onHeld?.();
    };
}

/** An open message box of this chat takes what is handed back while it is open. Returns how to stop. */
export function whenHandedBack(roomId: string, take: () => void): () => void {
    const box = { roomId, take };
    boxes.add(box);
    return () => void boxes.delete(box);
}

/** A voice note stays held while the box's recorder is busy (`takesNote` false). */
export function takeUnsent(roomId: string, takesNote = true): Unsent {
    if (carried?.roomId !== roomId) return { files: [], words: "" };
    const { files, words, note, failure } = carried;
    carried = note && !takesNote ? { roomId, files: [], words: "", note } : undefined;
    return { files, words, failure, ...(takesNote ? { note } : {}) };
}
