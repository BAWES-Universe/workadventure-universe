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
    /** The name of the bot that sent the card, so the one who is asked, when the chat says it. */
    bot: string | undefined;
}

/** The version on the window's screen, and the name of the bot that made the artifact. */
export interface ShownArtifact {
    id: string;
    version: number;
    maker: string;
}

/**
 * The card to reply to: a card of the version on show (a bot reads the version off the card, so no other will do) that
 * can be replied to. The maker's own is preferred over another bot's, then the newest. `present` says whether the bot
 * that sent it is still there to read the reply.
 */
export function cardToReplyTo(
    messages: readonly ChatMessage[],
    shown: ShownArtifact,
    present: (message: ChatMessage) => boolean = () => true
): ChatMessage | undefined {
    let anothers: ChatMessage | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        const card = cardOfMessage(message);
        if (card?.id !== shown.id || card.version !== shown.version) continue;
        if (!get(message.canReply) || !present(message)) continue;
        if (message.sender?.username === shown.maker) return message;
        anothers ??= message;
    }
    return anothers;
}

/**
 * Tells `found` which card a change can be asked on in the chat the artifact was opened from, and again whenever that
 * chat's messages change (a bot that walks away leaves a line there). Undefined: there is no bot there to ask.
 */
export function watchChangeTarget(
    chat: ArtifactChat | undefined,
    shown: ShownArtifact,
    found: (target: ChangeTarget | undefined) => void
): Unsubscriber {
    let stopped = false;
    let unsubscribe: Unsubscriber | undefined;
    let unwatchCard: Unsubscriber | undefined;
    found(undefined);
    // `pick` again when the card offered is deleted: a deletion alone leaves the list of messages as it was
    const offer = (room: ChatRoom, pick: () => ChatMessage | undefined) => {
        unwatchCard?.();
        unwatchCard = undefined;
        const message = pick();
        found(message ? { room, message, bot: message.sender?.username } : undefined);
        unwatchCard = message?.isDeleted.subscribe((deleted) => {
            if (deleted) offer(room, pick);
        });
    };

    const watch = async (): Promise<void> => {
        if (!chat) return;
        if (chat.kind === "nearby") {
            const room = gameManager.getCurrentGameScene().proximityChatRoom;
            unsubscribe = room.messages.subscribe((messages) =>
                offer(room, () =>
                    room.currentSpaceName === chat.ref
                        ? cardToReplyTo(messages, shown, (card) => room.isHere(card.sender?.spaceUserId))
                        : undefined
                )
            );
            return;
        }
        const room = (await gameManager.getChatConnection()).getRoomByID(chat.ref);
        if (stopped || !room) return;
        unsubscribe = room.messages.subscribe((messages) => offer(room, () => cardToReplyTo(messages, shown)));
    };
    // A chat that cannot be read here only means there is nothing to offer
    watch().catch(() => undefined);

    return () => {
        stopped = true;
        unsubscribe?.();
        unwatchCard?.();
    };
}

/** Opens that chat with a reply to the card picked and the box that says what is changing; on a phone the chat stays low. */
export async function askToChange(target: ChangeTarget, about: Omit<ChangingArtifact, "messageId">): Promise<void> {
    const changing = { ...about, messageId: target.message.id };
    changingArtifactStore.set(changing);
    showRoom(target.room);
    // The box of the chat that was open must be gone first, or it would take the reply for its own draft
    await tick();
    selectedChatMessageToReply.set(target.message);
    // Sent or put away: an ordinary reply to the same card later is just a reply
    const stop = selectedChatMessageToReply.subscribe((picked) => {
        if (picked?.id === target.message.id) return;
        // Not when a later request has taken its place
        if (get(changingArtifactStore) === changing) changingArtifactStore.set(undefined);
        queueMicrotask(() => stop());
    });
    chatComposerFocusRequestStore.set(Date.now());
    lowerChatSheet();
}
