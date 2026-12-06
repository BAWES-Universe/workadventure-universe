import { describe, expect, it, vi } from "vitest";
import type { MatrixEvent } from "matrix-js-sdk";
import { dropFailedSend } from "../dropFailedSend";

const event = (body: string, id: string, status: string | null = "not_sent") =>
    ({ status, getContent: () => ({ body }), getId: () => id } as unknown as MatrixEvent);

describe("dropFailedSend", () => {
    it("cancels only the event this send made (new, not sent, these words)", () => {
        const older = event("hi", "$older");
        const made = event("hi", "$made");
        const otherWords = event("other words", "$other");
        const alreadySent = event("hi", "$sent", "sent");
        const cancelPendingEvent = vi.fn();
        const dropped = dropFailedSend(
            { getPendingEvents: () => [older, made, otherWords, alreadySent] },
            { cancelPendingEvent },
            new Set([older]),
            "hi"
        );
        expect(cancelPendingEvent).toHaveBeenCalledTimes(1);
        expect(cancelPendingEvent).toHaveBeenCalledWith(made);
        expect(dropped).toEqual(["$made"]);
    });

    it("does nothing when the chat kept nothing", () => {
        const cancelPendingEvent = vi.fn();
        expect(dropFailedSend({ getPendingEvents: () => [] }, { cancelPendingEvent }, new Set(), "hi")).toEqual([]);
        expect(cancelPendingEvent).not.toHaveBeenCalled();
    });
});
