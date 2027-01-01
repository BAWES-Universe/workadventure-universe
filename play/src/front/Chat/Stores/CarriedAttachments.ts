// Files attached and not sent when the conversation screen leaves for the map: its message box goes, and the next box
// of the same chat takes them. Kept in memory only, and never sent by itself.
let carryingFrom: string | undefined;
let carried: { roomId: string; files: File[] } | undefined;

export function carryAttachmentsOf(roomId: string): void {
    carryingFrom = roomId;
}

/** A closing message box hands over what it still holds, when it was asked to. */
export function leaveAttachments(roomId: string, files: File[]): void {
    if (carryingFrom !== roomId) return;
    carryingFrom = undefined;
    carried = files.length > 0 ? { roomId, files } : undefined;
}

export function takeAttachments(roomId: string): File[] {
    if (carried?.roomId !== roomId) return [];
    const { files } = carried;
    carried = undefined;
    return files;
}
