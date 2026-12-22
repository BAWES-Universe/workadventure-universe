import { countPeopleAndBots } from "../UserProvider/WorldUserProvider";

/** Who is in each room, by the room's address, as the chat's people list keeps it. */
export type UsersByRoom = Map<string | undefined, { users: { isBot?: boolean }[] }>;

/** A room's address without what does not say which room it is (where you arrive in it, its options). */
function roomAddress(url: string): string | undefined {
    try {
        const parsed = new URL(url);
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        return undefined;
    }
}

/** The people (never bots) in the room at `url`. 0 when it is empty or this game cannot tell. */
export function peopleInRoom(usersByRoom: UsersByRoom, url: string): number {
    const wanted = roomAddress(url);
    if (!wanted) return 0;
    let people = 0;
    for (const [playUri, entry] of usersByRoom) {
        if (playUri !== undefined && roomAddress(playUri) === wanted) people += countPeopleAndBots(entry.users).people;
    }
    return people;
}
