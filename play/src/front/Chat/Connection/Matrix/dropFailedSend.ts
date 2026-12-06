import { EventStatus } from "matrix-js-sdk";
import type { MatrixEvent } from "matrix-js-sdk";

/**
 * "Not sent" has to mean not sent. The chat keeps an event it could not send and sends it again when it reconnects, so a person who
 * taps again after a failure would send the same words twice. This cancels the events a failed send left behind (only those made
 * since `before` was taken, with these words), and says which they were so the caller can forget them too.
 */
export function dropFailedSend(
    room: { getPendingEvents(): MatrixEvent[] },
    client: { cancelPendingEvent(event: MatrixEvent): void },
    before: ReadonlySet<MatrixEvent>,
    message: string
): string[] {
    const dropped: string[] = [];
    for (const event of room.getPendingEvents()) {
        if (before.has(event) || event.status !== EventStatus.NOT_SENT || event.getContent().body !== message) continue;
        client.cancelPendingEvent(event);
        const eventId = event.getId();
        if (eventId) dropped.push(eventId);
    }
    return dropped;
}
