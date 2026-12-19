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
import type { Contact } from "./link";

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

export async function resolveContact(link: Contact): Promise<Destination> {
    const world = gameManager.currentStartedRoom;
    if (!world.isChatEnabled || (world.expireOn && new Date() > world.expireOn)) return "unavailable";
    const guest = link.kind === "brick" && link.id === GUEST_BRICK_ID;
    const signedIn = get(userIsConnected);
    if (!guest && !world.isMatrixChatEnabled) return "unavailable";
    if (!guest && !signedIn) return "signin";
    if (guest && signedIn) return "unavailable";
    botApiService.initialize(localUserStore.getAuthToken(), ADMIN_URL, world.key, getBotServerUrl());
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
    if (existing) return joined(existing) ? { room: existing } : "unavailable";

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

export async function continueChat(room: ChatRoom) {
    await waitForStoreValue(gameSceneIsLoadedStore);
    if (room.id === GUEST_BRICK_ID ? !get(userIsConnected) : joined(room)) showRoom(room);
}
