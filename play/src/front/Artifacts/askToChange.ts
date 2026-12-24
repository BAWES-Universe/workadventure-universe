import { tick } from "svelte";
import { get, type Unsubscriber } from "svelte/store";
import { lowerChatSheet } from "../Chat/ChatSheetStore";
import type { ChatMessage, ChatRoom } from "../Chat/Connection/ChatConnection";
import { showRoom } from "../Chat/Utils";
import { selectedChatMessageToReply } from "../Chat/Stores/ChatStore";
import { gameManager } from "../Phaser/Game/GameManager";
import { chatComposerFocusRequestStore } from "../Stores/ChatStore";
import type { ArtifactChat } from "./ArtifactApi";
import { cardOfMessage, changingArtifactStore, type ChangingArtifact } from "./changingArtifact";

/** The artifact's card in the chat with its bot: the next message is a reply to it. */
export interface ChangeTarget {
    room: ChatRoom;
    message: ChatMessage;
}

/**
 * The newest card of this artifact that can be replied to, or undefined. `present` says whether the bot that sent it is
 * still there to read the reply.
 */
export function newestCardMessage(
    messages: readonly ChatMessage[],
    artifactId: string,
    present: (message: ChatMessage) => boolean = () => true
): ChatMessage | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (cardOfMessage(message)?.id !== artifactId) continue;
        if (get(message.canReply) && present(message)) return message;
    }
    return undefined;
}

/**
 * Tells `found` which card a change can be asked on in the chat the artifact was opened from, and again whenever that
 * chat's messages change (a bot that walks away leaves a line there). Undefined: there is no bot there to ask.
 */
export function watchChangeTarget(
    chat: ArtifactChat | undefined,
    artifactId: string,
    found: (target: ChangeTarget | undefined) => void
): Unsubscriber {
    let stopped = false;
    let unsubscribe: Unsubscriber | undefined;
    found(undefined);

    const watch = async (): Promise<void> => {
        if (!chat) return;
        if (chat.kind === "nearby") {
            const room = gameManager.getCurrentGameScene().proximityChatRoom;
            unsubscribe = room.messages.subscribe((messages) => {
                const message =
                    room.currentSpaceName === chat.ref
                        ? newestCardMessage(messages, artifactId, (card) => room.isHere(card.sender?.spaceUserId))
                        : undefined;
                found(message ? { room, message } : undefined);
            });
            return;
        }
        const room = (await gameManager.getChatConnection()).getRoomByID(chat.ref);
        if (stopped || !room) return;
        unsubscribe = room.messages.subscribe((messages) => {
            const message = newestCardMessage(messages, artifactId);
            found(message ? { room, message } : undefined);
        });
    };
    // A chat that cannot be read here only means there is nothing to offer
    watch().catch(() => undefined);

    return () => {
        stopped = true;
        unsubscribe?.();
    };
}

/** Opens that chat with a reply to the card picked and the box that says what is changing; on a phone the chat stays low. */
export async function askToChange(target: ChangeTarget, about: Omit<ChangingArtifact, "messageId">): Promise<void> {
    changingArtifactStore.set({ ...about, messageId: target.message.id });
    showRoom(target.room);
    // The box of the chat that was open must be gone first, or it would take the reply for its own draft
    await tick();
    selectedChatMessageToReply.set(target.message);
    // Sent or put away: an ordinary reply to the same card later is just a reply
    const stop = selectedChatMessageToReply.subscribe((picked) => {
        if (picked?.id === target.message.id) return;
        changingArtifactStore.set(undefined);
        queueMicrotask(() => stop());
    });
    chatComposerFocusRequestStore.set(Date.now());
    lowerChatSheet();
}
