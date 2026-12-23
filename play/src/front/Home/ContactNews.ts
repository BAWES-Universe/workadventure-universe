import type { Readable, Unsubscriber } from "svelte/store";
import { get } from "svelte/store";
import { z } from "zod";
import type { ChatRoom, ChatRoomMembershipManagement } from "../Chat/Connection/ChatConnection";
import type { FriendsState } from "../Chat/Stores/FriendsStore";
import { friendsStore } from "../Chat/Stores/FriendsStore";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { gameManager } from "../Phaser/Game/GameManager";
import { refreshChatRequests } from "./Requests";

/** How often the requests are read again while the page is looked at: nothing tells about a new one from a stranger. */
const READ_EVERY_MS = 60_000;

const contact = z.object({ reachable: z.array(z.string()), blocked: z.array(z.string()) });

type Invitation = ChatRoom & Partial<ChatRoomMembershipManagement>;

/**
 * Answers invitations to a chat between two: a friend, or someone who shares a universe with you, writes and the chat is
 * simply there; one from someone you blocked goes away. Any other stays in the list as an invitation.
 */
export async function answerDirectInvitations(invitations: Invitation[]): Promise<void> {
    const from = invitations.flatMap((room) => (room.directInviter ? [{ room, inviter: room.directInviter }] : []));
    if (from.length === 0) return;
    const { reachable, blocked } = contact.parse(
        await botApiService.whoMayWrite([...new Set(from.map(({ inviter }) => inviter))])
    );
    await Promise.all(
        from.map(async ({ room, inviter }) => {
            if (reachable.includes(inviter)) await room.joinRoom?.();
            else if (blocked.includes(inviter)) await room.leaveRoom?.();
        })
    );
}

/** Who is a friend, asks to be one or is blocked, without where they are: that changes all the time. */
function whoIsWhat(friends: FriendsState): string {
    const list = friends.status === "signedOut" ? undefined : friends.list;
    return [list?.friends, list?.incoming, list?.blocked]
        .map((people) => (people ?? []).map(({ uuid }) => uuid).join())
        .join(";");
}

/**
 * Keeps what other people want of you up to date while the tabs are there: requests to be friends or to chat, and chats
 * that someone who may write to you just started.
 */
export function followContactNews(): Unsubscriber {
    let known = false;
    const read = () => {
        if (!botApiService.isInitialized()) return;
        known = true;
        refreshChatRequests().catch((error: unknown) => console.error("Could not read the chat requests", error));
    };
    read();

    // Orbit's address comes with the room, for who arrives in one the usual way.
    const stops: Unsubscriber[] = [
        botApiService.onInitialize(() => {
            if (!known) read();
        }),
    ];
    let stopped = false;
    const answered = new Set<string>();
    const follow = (invitations: Readable<ChatRoom[]>) =>
        invitations.subscribe((rooms) => {
            const fresh = rooms.filter((room) => room.directInviter && !answered.has(room.id));
            if (fresh.length === 0) return;
            for (const { id } of fresh) answered.add(id);
            // Someone you asked may have said yes: your message is then due in this chat.
            read();
            answerDirectInvitations(fresh).catch((error: unknown) => {
                // It stays in the list with its Accept and Decline, and is looked at again with the next one.
                console.warn("Could not answer the invitations to chat", error);
                for (const { id } of fresh) answered.delete(id);
            });
        });
    gameManager
        .getChatConnection()
        .then((connection) => {
            if (!stopped) stops.push(follow(connection.invitations));
        })
        .catch((error: unknown) => console.error("Could not get the chats", error));

    // A new friend, a request answered, someone blocked: said by the server at once.
    let lists = whoIsWhat(get(friendsStore));
    stops.push(
        friendsStore.subscribe((friends) => {
            const now = whoIsWhat(friends);
            if (now === lists) return;
            lists = now;
            read();
        })
    );

    const looking = () => {
        if (document.visibilityState === "visible") read();
    };
    document.addEventListener("visibilitychange", looking);
    const timer = setInterval(looking, READ_EVERY_MS);
    return () => {
        stopped = true;
        for (const stop of stops) stop();
        document.removeEventListener("visibilitychange", looking);
        clearInterval(timer);
    };
}
