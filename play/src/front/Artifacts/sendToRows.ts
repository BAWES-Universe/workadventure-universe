import { derived, readable } from "svelte/store";
import type { Readable } from "svelte/store";
import LL from "../../i18n/i18n-svelte";
import { gameManager } from "../Phaser/Game/GameManager";
import { localUserStore } from "../Connection/LocalUserStore";
import type { PictureStore } from "../Stores/PictureStore";
import { areaChatRooms } from "../Chat/Stores/AreaPresenceStore";
import { currentChatPeople } from "../Chat/Stores/ChatPeopleLookup";
import {
    createColourByChatIdStore,
    createNameByChatIdStore,
    createWokaByChatIdStore,
    personColour,
    personName,
    personPicture,
} from "../Chat/Stores/ChatUserWokaStore";
import type { PersonColourOf } from "../Chat/Stores/ChatUserWokaStore";
import { directRoomsWithStore } from "../Chat/Components/OneList/OneListStore";
import {
    brickPicture,
    myBricksByChatId,
    myDeletedBrickChatIds,
    withMyBrickNames,
    withMyBricks,
} from "../Chat/Bricks/MyBricksStore";
import { ownBrickInChat, type BrickCard } from "../Chat/Bricks/Brick";
import type { SendTarget } from "./sendTo";
import { isBrickChat, sendEntriesStore, type SendEntry } from "./sendToTargets";

/**
 * The list of chats "Send to…" and Forward choose from: the person's chats as the list of chats shows them (the same names, pictures and
 * colours), each as one row. A row is one chat; the sheets draw it and say what to do when it is chosen.
 */
export interface SendRow {
    entry: SendEntry;
    id: string;
    title: string;
    partnerId: string | undefined;
    picture: PictureStore | undefined;
    group: SendTarget["group"];
    /** One of the person's own Bricks (the others are someone else's). */
    ownBrick: boolean;
    /** "12 people", for a group. */
    sub: string;
}

export interface SendRows {
    rows: Readable<SendRow[]>;
    colourOf: Readable<PersonColourOf>;
}

function sceneOrUndefined() {
    try {
        return gameManager.getCurrentGameScene();
    } catch {
        // No map yet: the chat's own names and pictures are all there is
        return undefined;
    }
}

function rowOf(
    entry: SendEntry,
    myChatId: string | null | undefined,
    bricksByChatId: ReadonlyMap<string, BrickCard>,
    names: Map<string, string>,
    wokas: Map<string, PictureStore>,
    countPeople: (count: number) => string
): SendRow {
    const brick = ownBrickInChat(entry.memberIds, myChatId, bricksByChatId);
    const direct = entry.room.type === "direct" || brick !== undefined;
    const partnerId = direct ? entry.memberIds.find((id) => id !== myChatId) : undefined;
    const title = brick
        ? brick.name
        : entry.room.type === "direct"
        ? personName(names, partnerId, entry.roomName)
        : entry.roomName;
    const picture = brick
        ? brickPicture(brick.characterTextureId)
        : partnerId
        ? personPicture(wokas, partnerId, entry.room.pictureStore)
        : undefined;
    return {
        entry,
        id: entry.room.id,
        title,
        partnerId,
        picture,
        group: brick || isBrickChat(entry, myChatId) ? "brick" : "chat",
        ownBrick: brick !== undefined,
        sub: !direct && entry.memberIds.length > 0 ? countPeople(entry.memberIds.length) : "",
    };
}

/** Every chat the person can send to, as rows, kept current. Call it once for each sheet. */
export function createSendRows(): SendRows {
    const chat = gameManager.chatConnection;
    const myChatId = localUserStore.getChatId();
    // The chat of an area and the chat of a Brick that waits deleted stay out of the list, as in the list of chats
    const deletedBrickRoomIds = directRoomsWithStore(chat.directRooms, myDeletedBrickChatIds, chat.folders);
    const hiddenRoomIds: Readable<ReadonlySet<string>> = derived(
        [areaChatRooms.hiddenRoomIds, deletedBrickRoomIds],
        ([$area, $deleted]) => ($deleted.length === 0 ? $area : new Set([...$area, ...$deleted]))
    );
    const entries = sendEntriesStore(
        { directRooms: chat.directRooms, rooms: chat.rooms, folders: chat.folders },
        hiddenRoomIds
    );
    // The same names, pictures and colours as the list of chats: a person is called what they go by in Universe
    const scene = sceneOrUndefined();
    const chatPeople = withMyBricks(currentChatPeople()?.store);
    const wokaByChatId: Readable<Map<string, PictureStore>> = scene
        ? createWokaByChatIdStore(scene.userProviderMerger, chatPeople)
        : readable(new Map<string, PictureStore>());
    const nameByChatId: Readable<Map<string, string>> = scene
        ? withMyBrickNames(createNameByChatIdStore(scene.userProviderMerger, chatPeople))
        : readable(new Map<string, string>());
    const colourByChatId = scene
        ? createColourByChatIdStore(scene.userProviderMerger)
        : readable(new Map<string, string>());
    const colourOf: Readable<PersonColourOf> = derived(
        colourByChatId,
        ($colours) => (chatId: string | undefined, name: string | undefined) => personColour($colours, chatId, name)
    );
    const rows = derived(
        [entries, myBricksByChatId, nameByChatId, wokaByChatId, LL],
        ([$entries, $bricks, $names, $wokas, $LL]) =>
            $entries.map((entry) =>
                rowOf(entry, myChatId, $bricks, $names, $wokas, (count) => $LL.chat.peopleTab.countPeople({ count }))
            )
    );
    return { rows, colourOf };
}
