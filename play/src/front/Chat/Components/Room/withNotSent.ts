import type { ChatMessage } from "../../Connection/ChatConnection";

/** When a message was sent on this device's clock, the one a message that was not sent is stamped with. */
export function sentAt(message: ChatMessage): number {
    return message.sentHereAt ?? message.date?.getTime() ?? Number.NEGATIVE_INFINITY;
}

/**
 * The messages of a chat with the ones that were not sent, each at the place it was sent. The chat's own list keeps its order (the
 * server's); one that has arrived is shown from that list only.
 */
export function withNotSent(messages: readonly ChatMessage[], notSent: readonly ChatMessage[]): readonly ChatMessage[] {
    if (notSent.length === 0) return messages;
    const listed = new Set(messages.map((message) => message.id));
    const shown = [...messages];
    for (const row of [...notSent].sort((a, b) => sentAt(a) - sentAt(b))) {
        if (listed.has(row.unsent?.eventId() ?? row.id)) continue;
        let at = shown.length;
        while (at > 0 && sentAt(shown[at - 1]) > sentAt(row)) at--;
        shown.splice(at, 0, row);
    }
    return shown;
}
