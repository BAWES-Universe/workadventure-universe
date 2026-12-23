import type { Unsubscriber } from "svelte/store";
import { derived, readable } from "svelte/store";
import type { ChatUser } from "../Chat/Connection/ChatConnection";
import { countPeopleAndBots } from "../Chat/UserProvider/WorldUserProvider";
import type { UsersByRoom } from "../Chat/UserProviderMerger/UserProviderMerger";
import { gameManager } from "../Phaser/Game/GameManager";
import { gameSceneIsLoadedStore } from "./GameSceneStore";

interface WorldUsers {
    roomName: string | undefined;
    roomUrl: string | undefined;
    /**
     * Everyone in each room of this world, whatever is typed in a search. Who belongs to it and is away is in no room.
     * Undefined until it is known, and in a room that does not list people.
     */
    byRoom: UsersByRoom | undefined;
}

const NOBODY: WorldUsers = { roomName: undefined, roomUrl: undefined, byRoom: undefined };

/** The room on screen, with everyone the People tab lists, followed from room to room. */
const worldUsersStore = readable<WorldUsers>(NOBODY, (set) => {
    let stopUsers: Unsubscriber | undefined;
    let generation = 0;
    const stopScene = gameSceneIsLoadedStore.subscribe((loaded) => {
        const mine = ++generation;
        stopUsers?.();
        stopUsers = undefined;
        const scene = loaded ? gameManager.tryGetCurrentGameScene() : undefined;
        if (!scene) {
            set(NOBODY);
            return;
        }
        const room = { roomName: scene.room.roomName?.trim() || undefined, roomUrl: scene.roomUrl };
        set({ ...room, byRoom: undefined });
        if (!scene.room.isChatOnlineListEnabled) return;
        scene.userProviderMerger
            .then((merger) => {
                if (mine !== generation) return;
                stopUsers = merger.allUsersByRoomStore.subscribe((byRoom) => set({ ...room, byRoom }));
            })
            .catch((error: unknown) => console.error("Could not read who is in the room", error));
    });
    return () => {
        generation++;
        stopUsers?.();
        stopScene();
    };
});

export const usersByRoomStore = derived(worldUsersStore, ({ byRoom }) => byRoom);

export interface WhoIsHere {
    roomName: string | undefined;
    roomUrl: string | undefined;
    /** Undefined until it is known, and in a room that does not list people. */
    here: { count: number; people: number; bots: number; faces: ChatUser[] } | undefined;
}

/**
 * The room's name, and who is in it: the same list as the People tab, so "3 people · 2 bots" and the tab's room row
 * always agree.
 */
export const whoIsHereStore = derived(worldUsersStore, ({ roomName, roomUrl, byRoom }): WhoIsHere => {
    if (!byRoom) return { roomName, roomUrl, here: undefined };
    const users = byRoom.get(roomUrl)?.users ?? [];
    return {
        roomName,
        roomUrl,
        here: { count: users.length, ...countPeopleAndBots(users), faces: users.filter((user) => !user.isBot) },
    };
});

/** Everyone online in this world, in whatever room, bots left out. Undefined until it is known. */
export const peopleOnlineStore = derived(worldUsersStore, ({ byRoom }): ChatUser[] | undefined =>
    byRoom
        ? [...byRoom.entries()]
              .filter(([playUri]) => playUri !== undefined)
              .flatMap(([, entry]) => entry.users.filter((user) => !user.isBot))
        : undefined
);
