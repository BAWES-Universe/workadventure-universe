import type { RoomSharing } from "@workadventure/messages";
import type { SocketData } from "./Websocket/SocketData";

/** Someone in a room: `playUri` is where they are, empty while they only look in. */
interface Person {
    uuid: string;
    playUri: string;
    sharing: RoomSharing | undefined;
}
export type Viewer = Pick<SocketData, "lookingIn" | "userUuid" | "friendUuids" | "sharing" | "roomId">;

/** What a viewer is told of a person: that they are online and in which room, only that they are online, or nothing. */
export type SeenAs = "placed" | "online" | "unseen";

export function shareAUniverse(person: RoomSharing | undefined, viewer: RoomSharing | undefined): boolean {
    return person?.universes.some((universe) => viewer?.universes.includes(universe)) ?? false;
}

/**
 * People in one room always see each other. From outside, looking in included, the person's own choice counts, as Orbit's
 * Live now has it (seenFromOutside in its lib/people-settings.ts): a stranger is told of them only if they chose everyone.
 * Without Orbit there are no choices, and everyone is told.
 */
export function seenFromOutside(person: Person, viewer: Viewer): SeenAs {
    const { uuid, sharing } = person;
    if (!sharing || uuid === viewer.userUuid) return "placed";
    if (!viewer.lookingIn && person.playUri === viewer.roomId) return "placed";
    if (sharing.hiddenFrom.includes(viewer.userUuid) || viewer.sharing?.hiddenFrom.includes(uuid)) return "unseen";
    if (sharing.shareRoom === "everyone") return "placed";
    const friend = viewer.friendUuids?.has(uuid) === true;
    const known = friend || shareAUniverse(sharing, viewer.sharing);
    if (sharing.shareRoom === "members" ? known : sharing.shareRoom === "friends" && friend) return "placed";
    return known ? "online" : "unseen";
}
