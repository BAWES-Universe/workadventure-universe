import type { RoomDescription } from "@workadventure/messages";
import { isBot } from "./AreaSpaceRights";

/**
 * Who is in a room, for the admin's room list (the Discord report, #1389): everyone (nbUsers, as before), how many of
 * them are bots, and the people's names, one per account (several tabs of one person are one name), A to Z. Their ids
 * go along, so the admin can tell who is inside a room whose rule changed. Only a bot's own account is left out of
 * the ids: a person whose role happens to be called "bot" is still a person who can be asked to leave.
 */
export function describeRoom(
    roomId: string,
    users: Iterable<{ uuid: string; name: string; tags: string[] }>
): RoomDescription {
    let nbUsers = 0;
    let nbBots = 0;
    const names = new Map<string, string>();
    const uuids = new Set<string>();
    for (const user of users) {
        nbUsers++;
        if (!user.uuid.startsWith("bot-")) {
            uuids.add(user.uuid);
        }
        if (isBot(user)) {
            nbBots++;
        } else if (!names.has(user.uuid)) {
            names.set(user.uuid, user.name);
        }
    }
    const peopleNames = [...names.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    return { roomId, nbUsers, nbBots, peopleNames, peopleUuids: [...uuids] };
}
