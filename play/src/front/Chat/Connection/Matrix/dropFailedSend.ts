import { EventStatus } from "matrix-js-sdk";
import type { MatrixEvent } from "matrix-js-sdk";

/**
 * "Not sent" has to mean not sent. The chat keeps an event it could not send and sends it again when it reconnects, so a person who
 * taps again after a failure would send the same words twice. This cancels the event a failed send left behind, found by the
 * transaction id the send was made with (never by its words: a message the person typed with the same words is not this one), and says
 * which it was so the caller can forget it too.
 */
export function dropFailedSend(
    room: { getPendingEvents(): MatrixEvent[] },
    client: { cancelPendingEvent(event: MatrixEvent): void },
    txnId: string
): string[] {
    const dropped: string[] = [];
    for (const event of room.getPendingEvents()) {
        if (event.getTxnId() !== txnId || event.status !== EventStatus.NOT_SENT) continue;
        client.cancelPendingEvent(event);
        const eventId = event.getId();
        if (eventId) dropped.push(eventId);
    }
    return dropped;
}
