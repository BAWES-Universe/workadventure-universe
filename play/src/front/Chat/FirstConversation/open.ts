import { get, derived } from "svelte/store";
import { gameManager } from "../../Phaser/Game/GameManager";
import { localUserStore } from "../../Connection/LocalUserStore";
import { userIsConnected } from "../../Stores/MenuStore";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { getBotServerUrl } from "../../external-modules/bots/services/BotServerUrl";
import { ADMIN_URL } from "../../Enum/EnvironmentVariable";
import { waitForStoreValue } from "../../Stores/Utils/waitForStoreValue";
import { gameSceneIsLoadedStore } from "../../Stores/GameSceneStore";
import { findChatRoom } from "../../Notification/findChatRoom";
import type { ChatRoom, ChatRoomMembershipManagement } from "../Connection/ChatConnection";
import { brickChatId, openBrickChatWith, parseDirectChatAnswer } from "../Bricks/Brick";
import { loadMyBricks } from "../Bricks/MyBricksStore";
import { GUEST_BRICK_ID } from "../Bricks/GuestBrick";
import { guestBrickRoom } from "../Bricks/GuestBrickStore";
import { showRoom } from "../Utils";
import { draftMessageService } from "../Services/DraftMessageService";
import { openAppsPage } from "../Bricks/Apps/OpenApps";
import { chatVisibilityStore } from "../../Stores/ChatStore";
import { wordsAsComposerHtml } from "../Components/Room/ComposerWords";
import { firstWordsFor, forgetFirstWords, type Contact } from "./link";

function joined(room: ChatRoom | undefined): room is ChatRoom & ChatRoomMembershipManagement {
    return (
        !!room &&
        !room.isRoomFolder &&
        "myMembership" in room &&
        get((room as ChatRoom & ChatRoomMembershipManagement).myMembership) === "join"
    );
}

export type Destination =
    | { room: ChatRoom }
    | { start: () => Promise<ChatRoom | undefined>; address: string }
    | "signin"
    | "unavailable";

// Words typed before there was a chat with this person go into its message box, unless something is already there.
async function handOverFirstWords(roomId: string, myId: string, address: string) {
    const source = firstWordsFor(myId, address);
    if (!source) return;
    const id = `${roomId}-${myId}`;
    try {
        const committed = await draftMessageService.updateDraft(id, (saved) => {
            if (saved?.message || saved?.replyingToMessageId) return;
            return { id, roomId, userId: myId, message: wordsAsComposerHtml(source.words) };
        });
        if (committed) forgetFirstWords(myId, address, source);
    } catch (error) {
        // The words stay kept, and the chat opens all the same.
        console.warn("Could not put the typed words into the chat", error);
    }
}

export async function resolveContact(link: Contact): Promise<Destination> {
    const world = gameManager.currentStartedRoom;
    if (!world.isChatEnabled || (world.expireOn && new Date() > world.expireOn)) return "unavailable";
    const guest = link.kind === "brick" && link.id === GUEST_BRICK_ID;
    const signedIn = get(userIsConnected);
    if (!guest && !world.isMatrixChatEnabled) return "unavailable";
    if (!guest && !signedIn) return "signin";
    if (guest && signedIn) return "unavailable";
    botApiService.initialize(localUserStore.getAuthToken(), ADMIN_URL, world.key, getBotServerUrl());
    // As the map does: Orbit hears that this tab is in front and which chat it shows, so it sends no notification for it.
    if (signedIn) {
        import("../../Notification/Push/PushActivity")
            .then(({ startPushActivity }) => startPushActivity())
            .catch((error) => console.warn("Notifications: could not start reporting this tab", error));
    }
    const connection = await gameManager.getChatConnection(true);
    if (guest) {
        const room = guestBrickRoom();
        room.refresh();
        return { room };
    }
    await waitForStoreValue(
        derived(connection.connectionStatus, (state) => (state === "CONNECTING" ? undefined : state))
    );
    if (get(connection.connectionStatus) !== "ONLINE") return "unavailable";
    const myId = localUserStore.getChatId();
    if (!myId) return "unavailable";
    void loadMyBricks();
    if (link.kind === "room") {
        const room = await findChatRoom(connection, link.id);
        return joined(room) ? { room } : "unavailable";
    }
    const address = link.kind === "brick" ? brickChatId(link.id, myId) : link.id;
    if (!address || address === myId) return "unavailable";
    const existing = connection.getDirectRoomFor(address);
    if (existing) {
        if (!joined(existing)) return "unavailable";
        await handOverFirstWords(existing.id, myId, address);
        return { room: existing };
    }

    // Merely loading an external URL must never create a DM or invite someone. Only the first Send does that.
    async function startDirect(id: string) {
        if (localUserStore.getChatId() !== myId || !get(userIsConnected)) return;
        const room = await connection.createDirectRoom(id);
        return joined(room) ? room : undefined;
    }
    if (link.kind === "person") return { address, start: () => startDirect(address) };
    return {
        address,
        start: () =>
            openBrickChatWith<ChatRoom>(link.id, {
                myChatId: myId,
                ask: async (id, me) => {
                    const answer = await botApiService.askDirectChat(id, me);
                    // A raw link is not authority to guess a bot account when the server refuses.
                    if (!parseDirectChatAnswer(answer)) throw new Error("Chat unavailable");
                    return answer;
                },
                hasChatWith: (id) => !!connection.getDirectRoomFor(id),
                hasRoom: (id) => get(connection.directRooms).some((room) => room.id === id),
                openRoom: async (id) => {
                    const room = await findChatRoom(connection, id);
                    return joined(room) && room.type === "direct" ? room : undefined;
                },
                openChatWith: async (id) => (id === address ? startDirect(id) : undefined),
                sayStillLoading: () => undefined,
                sleep: (ms) =>
                    new Promise((resolve) => {
                        setTimeout(resolve, ms);
                    }),
                now: Date.now,
            }),
    };
}

/** "Open Apps" on the key warning: the Apps page is part of the map's chat panel. */
export async function continueToApps() {
    await waitForStoreValue(gameSceneIsLoadedStore);
    openAppsPage();
    chatVisibilityStore.set(true);
}

export async function continueChat(room: ChatRoom) {
    await waitForStoreValue(gameSceneIsLoadedStore);
    if (room.id === GUEST_BRICK_ID ? !get(userIsConnected) : joined(room)) showRoom(room);
}
