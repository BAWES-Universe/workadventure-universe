import { derived, readable, type Readable } from "svelte/store";
import { countPeopleAndBots } from "../UserProvider/WorldUserProvider";

/** Who is in each room, by the room's address, as the chat's people list keeps it. */
export type UsersByRoom = Map<
    string | undefined,
    {
        users: {
            isBot?: boolean;
            inConversation?: Readable<boolean | undefined>;
            onACall?: Readable<boolean | undefined>;
        }[];
    }
>;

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

/** Whether nobody in the room at `url` is talking. Changes as people start and stop. */
export function quietIn(usersByRoom: UsersByRoom, url: string): Readable<boolean> {
    const wanted = roomAddress(url);
    const talking: Readable<boolean | undefined>[] = [];
    for (const [playUri, entry] of usersByRoom) {
        if (!wanted || playUri === undefined || roomAddress(playUri) !== wanted) continue;
        for (const user of entry.users) {
            if (user.isBot) continue;
            // In a bubble or meeting, or on a voice call with a Brick: either way they are talking
            for (const flag of [user.inConversation, user.onACall]) if (flag) talking.push(flag);
        }
    }
    return talking.length ? derived(talking, (values) => !values.some(Boolean)) : readable(true);
}
