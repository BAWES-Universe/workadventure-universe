import type { SpaceUser } from "@workadventure/messages";

/** Shown in place of the name of a room kept to chosen roles, to somebody who may not go in. */
export const PRIVATE_ROOM_NAME = "Private room";

/** A room URL's path, the part that names the room whatever host it was reached on. */
export function pathOf(playUri: string): string {
    try {
        return new URL(playUri).pathname;
    } catch {
        return playUri;
    }
}

export interface RoomViewer {
    roomId: string;
    tags: string[];
    userUuid: string;
}

type Placed = Pick<SpaceUser, "playUri" | "roomName" | "roomOpenTo">;

export function isInRoom(viewer: RoomViewer, user: Placed): boolean {
    return pathOf(viewer.roomId) === pathOf(user.playUri);
}

/**
 * Whether this viewer holds something that opens the room (a role, or one of the accounts listed with the roles). The
 * tags are as old as the viewer's connection, so they only say whom to hide it from at once while Orbit is asked.
 * Orbit gives "*" for a room private in a public world: no tag holds it, so Orbit is asked about everybody outside.
 */
export function mayBeAllowed(viewer: RoomViewer, user: Placed): boolean {
    if (!user.roomOpenTo) return false;
    const opens = user.roomOpenTo.split(",");
    return opens.includes(viewer.userUuid) || viewer.tags.some((tag) => opens.includes(tag));
}

/**
 * A space user as one viewer may see them. In a room open to chosen roles only, its name and address go to those who
 * are in it and to those Orbit said may be told (`told`); which roles those are goes to no browser.
 */
export function asSeenBy<T extends Placed>(viewer: RoomViewer, user: T, told?: boolean): T {
    // Always a copy: what waits to be sent must not pick up a rule the stored one is given later
    if (user.roomOpenTo === undefined) {
        return { ...user };
    }
    return !user.roomOpenTo || told === true || isInRoom(viewer, user)
        ? { ...user, roomOpenTo: undefined }
        : { ...user, roomOpenTo: undefined, playUri: "", roomName: PRIVATE_ROOM_NAME };
}
