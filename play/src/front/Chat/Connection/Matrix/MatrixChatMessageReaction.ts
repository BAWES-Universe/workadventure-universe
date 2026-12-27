import type { MatrixEvent, Room } from "matrix-js-sdk";
import { MapStore } from "@workadventure/store-utils";
import type { Writable } from "svelte/store";
import { get, writable } from "svelte/store";
import type { ChatMessageReaction, ChatUser } from "../ChatConnection";
import { customEmojiName } from "../../../../common/CustomEmoji";
import type { EmojiOrigin } from "../../../../common/CustomEmoji";
import { chatUserFactory } from "./MatrixChatUser";
import { readEmojiOrigin } from "./MatrixEmoticons";
import { holdMatrixMedia } from "./MatrixMedia";

type EventId = string;
type ChatUserWithEventId = ChatUser & { eventId: EventId; emoji?: EmojiOrigin };

/** Which emoji a reaction with a universe's own one meant, as the reaction says. */
export function reactionEmojiOf(event: MatrixEvent): EmojiOrigin | undefined {
    const name = customEmojiName(event.getRelation()?.key ?? "");
    return name ? readEmojiOrigin(event.getContent(), name) : undefined;
}

export class MatrixChatMessageReaction implements ChatMessageReaction {
    key: string;
    messageId: string;
    users: MapStore<string, ChatUserWithEventId>;
    reacted: Writable<boolean>;

    /** toggle turns my reaction with this emoji on or off, through the message so quick clicks queue up. */
    constructor(private matrixRoom: Room, event: MatrixEvent, private toggle: () => Promise<void>) {
        const relation = event.getRelation();
        if (relation === null || relation.rel_type !== "m.annotation") {
            throw Error("Wrong matrix event object for MessageReaction");
        }

        const reactionKey = relation.key;
        const targetEventId = relation.event_id;

        if (reactionKey === undefined || targetEventId === undefined) {
            throw Error("ReactionKey is undefined or event_id is undefined");
        }
        this.key = reactionKey;
        this.messageId = targetEventId;
        this.users = new MapStore<string, ChatUserWithEventId>();
        this.reacted = writable(false);
        this.addUser(event.getSender(), event.getId(), reactionEmojiOf(event));
    }

    public addUser(userId: string | undefined, userReactionEventId: string | undefined, emoji?: EmojiOrigin) {
        if (userId === undefined || userReactionEventId === undefined) {
            return;
        }
        if (this.users.get(userId) !== undefined) {
            return;
        }
        const user = this.matrixRoom.client.getUser(userId);
        if (user) {
            this.users.set(user.userId, {
                ...chatUserFactory(user, this.matrixRoom.client),
                eventId: userReactionEventId,
                emoji,
            });
            this.reacted.set(this.users.get(this.matrixRoom.myUserId) !== undefined);
        }
    }

    public removeUser(userId: string) {
        this.users.delete(userId);
        if (get(this.reacted) && userId === this.matrixRoom.myUserId) {
            this.reacted.set(false);
        }
    }

    holdPicture(mxc: string) {
        return holdMatrixMedia(this.matrixRoom.client, mxc, "image/webp");
    }

    react() {
        this.toggle().catch((error) => console.error(error));
    }
}
