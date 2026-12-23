import { writable } from "svelte/store";
import { NEW_VERSION_CODE } from "../Connection/NewVersionReload";
import type { Room } from "../Connection/Room";

/**
 * The chats are up while the room beside them is still loading: true from the moment the chats can be shown until the
 * room is there (or something else takes the screen), for the first room, for every other one, and for a room that did
 * not open. Anything that asks for "the current scene" then gets the room's scene as it is, not started or not connected
 * yet (GameManager.getCurrentGameScene).
 */
export const chatBeforeRoomStore = writable(false);

/** Why a room did not open: it is for its members, it is gone, it is full, this page is too old for it, or it failed. */
export type RoomFailure = "members" | "gone" | "full" | "old" | "failed";

/** The room that is on its way while the chats are up. With `failure`, it did not open. */
export interface ComingRoom {
    room: Pick<Room, "roomName" | "href" | "key">;
    failure?: RoomFailure;
    /** The one they were in last, opened with Universe itself. */
    lastPlace?: boolean;
}

export const comingRoomStore = writable<ComingRoom | undefined>(undefined);

const FAILURES: Partial<Record<string, RoomFailure>> = {
    MEMBERS_ONLY: "members",
    ROOM_NOT_FOUND: "gone",
    WORLD_NOT_FOUND: "gone",
    WORLD_FULL: "full",
    [NEW_VERSION_CODE]: "old",
};
/** These are about the person, not about the room: they keep their own screen. */
const NOT_ABOUT_THE_ROOM = ["BANNED", "USER_BANNED", "UNAUTHORIZED"];

/** What an error's code says about the room, or undefined when it says nothing about it. */
export function roomFailureOf(code: string | undefined): RoomFailure | undefined {
    if (code !== undefined && NOT_ABOUT_THE_ROOM.includes(code)) return undefined;
    return FAILURES[code ?? ""] ?? "failed";
}
