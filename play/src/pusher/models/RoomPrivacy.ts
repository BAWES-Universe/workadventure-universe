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

/**
 * A space user as one viewer may see them. In a room open to chosen roles only, its name and address go to those who
 * are in it and to holders of a role that opens it; which roles those are goes to no browser.
 */
export function asSeenBy<T extends Pick<SpaceUser, "playUri" | "roomName" | "roomOpenTo">>(
    viewer: { roomId: string; tags: string[] },
    user: T
): T {
    if (user.roomOpenTo === undefined) {
        return user;
    }
    const opens = user.roomOpenTo.split(",");
    const shown =
        !user.roomOpenTo ||
        pathOf(viewer.roomId) === pathOf(user.playUri) ||
        viewer.tags.some((tag) => opens.includes(tag));
    return shown
        ? { ...user, roomOpenTo: undefined }
        : { ...user, roomOpenTo: undefined, playUri: "", roomName: PRIVATE_ROOM_NAME };
}
