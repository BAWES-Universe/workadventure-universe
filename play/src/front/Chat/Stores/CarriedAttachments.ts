// Files attached and not sent when the conversation screen leaves for the map: its message box goes, and the next box
// of the same chat takes them. A chat that keeps no draft hands over its typed words the same way.
// Kept in memory only, and never sent by itself.
let carryingFrom: { roomId: string; onHeld?: () => void } | undefined;
let carried: { roomId: string; files: File[]; words: string } | undefined;

/** `onHeld` is told when the closing box did hold something. */
export function carryUnsentOf(roomId: string, onHeld?: () => void): void {
    carryingFrom = { roomId, onHeld };
}

/** A closing message box hands over what it still holds, when it was asked to. */
export function leaveUnsent(roomId: string, files: File[], words = ""): void {
    if (carryingFrom?.roomId !== roomId) return;
    const { onHeld } = carryingFrom;
    carryingFrom = undefined;
    carried = files.length > 0 || words ? { roomId, files, words } : undefined;
    if (carried) onHeld?.();
}

export function takeUnsent(roomId: string): { files: File[]; words: string } {
    if (carried?.roomId !== roomId) return { files: [], words: "" };
    const { files, words } = carried;
    carried = undefined;
    return { files, words };
}
