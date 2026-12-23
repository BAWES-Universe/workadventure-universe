import type { SocketData } from "./Websocket/SocketData";

/**
 * Whether this viewer may be told that this person is in the room, or in which room they are. Someone who only looks in
 * is outside the room, so the person's own choice counts: everyone, friends, or nobody. People who walked in always see
 * who is there.
 */
export function mayBeSeenBy(
    person: { uuid: string; shareRoom: string },
    viewer: Pick<SocketData, "lookingIn" | "userUuid" | "friendUuids">
): boolean {
    if (!viewer.lookingIn || person.uuid === viewer.userUuid) return true;
    if (person.shareRoom === "nobody") return false;
    return person.shareRoom !== "friends" || viewer.friendUuids?.has(person.uuid) === true;
}
