/** The kept, not sent messages of a chat as the chat draws messages, each with its Try again and Delete. */
import type { MatrixEvent } from "matrix-js-sdk";
import { EventStatus } from "matrix-js-sdk";
import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import type { ChatMessage } from "../ChatConnection";
import type { MatrixChatMessage } from "./MatrixChatMessage";
import type { NotSentOutbox } from "./NotSentOutbox";

export class NotSentRows {
    private readonly made = new Map<string, MatrixChatMessage>();
    readonly messages: Readable<readonly ChatMessage[]>;

    private readonly stopFollowing: () => void;

    constructor(outbox: NotSentOutbox, build: (event: MatrixEvent) => MatrixChatMessage) {
        this.stopFollowing = outbox.followOtherTabs();
        this.messages = derived(outbox.entries, (entries) => {
            const kept = new Set(entries.map((entry) => entry.txnId));
            this.made.forEach((message, txnId) => {
                if (kept.has(txnId)) return;
                message.destroy();
                this.made.delete(txnId);
            });
            return entries.map(({ txnId, event }) => {
                const known = this.made.get(txnId);
                if (known) return known;
                const message = build(event);
                // Nothing can be done to a message the chat does not have
                message.canReact.set(false);
                message.canReply.set(false);
                message.canDelete.set(false);
                const sending = derived(outbox.entries, (now) =>
                    now.some((entry) => entry.txnId === txnId && entry.status !== EventStatus.NOT_SENT)
                );
                Object.assign(message, {
                    sending,
                    unsent: {
                        // The server's id once it has taken it
                        eventId: () => event.getId(),
                        retry: () => outbox.retry(txnId),
                        discard: () => outbox.discard(txnId),
                    },
                });
                this.made.set(txnId, message);
                return message;
            });
        });
    }

    destroy(): void {
        this.stopFollowing();
        this.made.forEach((message) => message.destroy());
        this.made.clear();
    }
}
