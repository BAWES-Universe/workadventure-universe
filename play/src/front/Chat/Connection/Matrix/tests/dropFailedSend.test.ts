import { describe, expect, it, vi } from "vitest";
import type { MatrixEvent } from "matrix-js-sdk";
import { dropFailedSend } from "../dropFailedSend";

const event = (txnId: string, id: string, status: string | null = "not_sent") =>
    ({ status, getTxnId: () => txnId, getId: () => id } as unknown as MatrixEvent);

describe("dropFailedSend", () => {
    it("cancels only the event this send made (its transaction, not sent), never one with the same words from the composer", () => {
        const composer = event("m1.1", "$composer");
        const made = event("m1.2", "$made");
        const alreadySent = event("m1.2", "$sent", "sent");
        const cancelPendingEvent = vi.fn();
        const dropped = dropFailedSend(
            { getPendingEvents: () => [composer, made, alreadySent] },
            { cancelPendingEvent },
            "m1.2"
        );
        expect(cancelPendingEvent).toHaveBeenCalledTimes(1);
        expect(cancelPendingEvent).toHaveBeenCalledWith(made);
        expect(dropped).toEqual(["$made"]);
    });

    it("does nothing when the chat kept nothing", () => {
        const cancelPendingEvent = vi.fn();
        expect(dropFailedSend({ getPendingEvents: () => [] }, { cancelPendingEvent }, "m1.2")).toEqual([]);
        expect(cancelPendingEvent).not.toHaveBeenCalled();
    });
});
