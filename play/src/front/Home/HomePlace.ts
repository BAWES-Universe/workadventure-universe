import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import { gameManager } from "../Phaser/Game/GameManager";
import { whoIsHereStore } from "../Stores/WhoIsHereStore";
import { comingRoomStore } from "./ChatBeforeRoom";

export interface HomePlace {
    url: string;
    name: string;
}

/** The room the Map tab goes to: the one on screen, or on its way there. */
export const homePlaceStore: Readable<HomePlace | undefined> = derived(
    [whoIsHereStore, comingRoomStore],
    ([{ roomUrl, roomName }, $coming]) => {
        if (roomUrl) return { url: roomUrl, name: roomName ?? "" };
        try {
            const room = $coming?.room ?? gameManager.currentStartedRoom;
            return { url: room.href, name: room.roomName?.trim() ?? "" };
        } catch {
            // No room yet: the tab keeps its icon.
            return undefined;
        }
    }
);
