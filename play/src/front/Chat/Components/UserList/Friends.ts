import type { Friend, FriendSession } from "@workadventure/messages";
import { AvailabilityStatus } from "@workadventure/messages";

/**
 * Pure rules for the People tab's friends: which group a friend is in, the faces row, and the time labels.
 * Kept free of Svelte and game state so they can be unit tested.
 */

export type FriendGroupKey = "here" | "inThisWorld" | "otherWorlds" | "offline";

/** Where a friend is, as far as the People tab knows. */
export interface PlacedFriend {
    friend: Friend;
    group: FriendGroupKey;
    /** The session to reach them at: the one here, else the one in this world, else their latest. */
    session: FriendSession | undefined;
    /** Online, but where is not known: they hide it, or presence is unavailable. */
    locationUnknown: boolean;
    status: AvailabilityStatus;
}

/** Someone online in this world, from the world's own list (it knows where they are even when presence is down). */
export interface WorldSighting {
    playUri: string;
    roomName: string;
    status: AvailabilityStatus;
}

/** "/@/universe/world" of a Universe room link, or the link's path for other maps (one map, one "world"). */
export function worldOf(playUri: string | undefined): string | undefined {
    if (!playUri) return undefined;
    let path: string;
    try {
        path = new URL(playUri, "https://universe.invalid").pathname;
    } catch {
        return undefined;
    }
    const parts = path.split("/").filter(Boolean);
    if (parts[0] === "@" && parts.length >= 3) return `/@/${parts[1]}/${parts[2]}`;
    return path;
}

export function isOnline(status: AvailabilityStatus | undefined): boolean {
    return status !== undefined && status !== AvailabilityStatus.UNCHANGED;
}

/**
 * Puts each friend in one group. The world's own list wins for anyone in it: they are here or in this world even
 * when presence is unavailable. Otherwise presence decides; without presence everyone else is offline (and the panel
 * says their status is unavailable).
 */
export function placeFriends(
    friends: readonly Friend[],
    currentRoomUrl: string | undefined,
    inWorld: (uuid: string) => WorldSighting | undefined,
    presenceAvailable: boolean
): PlacedFriend[] {
    const currentWorld = worldOf(currentRoomUrl);
    return friends.map((friend) => {
        const sighting = inWorld(friend.uuid);
        if (sighting) {
            const session: FriendSession = {
                playUri: sighting.playUri,
                universeName: "",
                worldName: "",
                roomName: sighting.roomName,
                availabilityStatus: sighting.status,
                quiet: false,
            };
            return {
                friend,
                group: sighting.playUri === currentRoomUrl ? "here" : "inThisWorld",
                session,
                locationUnknown: false,
                status: sighting.status,
            };
        }
        const presence = presenceAvailable ? friend.presence : undefined;
        if (!presence?.online) {
            return { friend, group: "offline", session: undefined, locationUnknown: !presenceAvailable, status: 0 };
        }
        const sessions = presence.sessions;
        const session =
            sessions.find((s) => s.playUri === currentRoomUrl) ??
            sessions.find((s) => currentWorld !== undefined && worldOf(s.playUri) === currentWorld) ??
            sessions[0];
        let group: FriendGroupKey = "otherWorlds";
        if (session && session.playUri === currentRoomUrl) group = "here";
        else if (session && currentWorld !== undefined && worldOf(session.playUri) === currentWorld)
            group = "inThisWorld";
        return {
            friend,
            group,
            session,
            locationUnknown: presence.locationHidden || !session,
            status: presence.availabilityStatus,
        };
    });
}

/**
 * A friend's sessions besides the one their row is about, by room. A session with no link (a house rule hides the
 * room, or the server could not say which it is) cannot be told from another one, so each counts: only one of them is
 * left out, and only when it stands for the row's own session.
 */
export function otherSessionsOf(sessions: readonly FriendSession[], at: FriendSession | undefined): FriendSession[] {
    if (!at) return [...sessions];
    if (at.playUri && sessions.some((s) => s.playUri === at.playUri)) {
        return sessions.filter((s) => s.playUri !== at.playUri);
    }
    // The row's session is a linkless one of these, or the world's list knows the room presence keeps back.
    const own = sessions.includes(at) ? sessions.indexOf(at) : sessions.findIndex((s) => !s.playUri);
    return sessions.filter((_, index) => index !== own);
}

/**
 * View profile gets the first button spot (and leaves ⋯) on rows that have neither Walk to nor Go, so Message stays
 * in the same place on every row. Rows with Walk to or Go keep it in ⋯.
 */
export function profileTakesFirstSpot(canViewProfile: boolean, canWalk: boolean, canGo: boolean): boolean {
    return canViewProfile && !canWalk && !canGo;
}

export function byName(a: { name: string }, b: { name: string }): number {
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

/** The four groups of the Friends view, each alphabetical. */
export function groupFriends(placed: readonly PlacedFriend[]): Record<FriendGroupKey, PlacedFriend[]> {
    const groups: Record<FriendGroupKey, PlacedFriend[]> = { here: [], inThisWorld: [], otherWorlds: [], offline: [] };
    for (const entry of placed) groups[entry.group].push(entry);
    for (const key of Object.keys(groups) as FriendGroupKey[]) {
        groups[key].sort((a, b) => byName(a.friend, b.friend));
    }
    return groups;
}

/**
 * How many friends are online right now, for the Friends chip: here, in this world, in another world, or online with
 * their place hidden. Offline friends are not counted, nor are the ones whose presence cannot be checked and who are
 * not in this world. It follows placeFriends, so it moves as friends come and go.
 */
export function onlineFriendsCount(placed: readonly PlacedFriend[]): number {
    return placed.filter((entry) => entry.group !== "offline").length;
}

/**
 * Friends online in other worlds, for the Everyone view's faces row: the most available first, then by name. A friend
 * who hides where they are is in it too, as just online.
 */
export function otherWorldFaces(placed: readonly PlacedFriend[]): PlacedFriend[] {
    return placed
        .filter((entry) => entry.group === "otherWorlds")
        .sort((a, b) => statusRank(a.status) - statusRank(b.status) || byName(a.friend, b.friend));
}

// Free to talk first; busy and do-not-disturb last.
function statusRank(status: AvailabilityStatus): number {
    switch (status) {
        case AvailabilityStatus.ONLINE:
            return 0;
        case AvailabilityStatus.BUSY:
        case AvailabilityStatus.DO_NOT_DISTURB:
            return 2;
        default:
            return 1;
    }
}

/** "5 min ago", "2 h ago", "yesterday"... in the player's language. Empty for a missing or unreadable date. */
export function relativeTime(iso: string | undefined, now: number, locale: string): string {
    if (!iso) return "";
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return "";
    const seconds = Math.round((time - now) / 1000);
    const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    const abs = Math.abs(seconds);
    if (abs < 60) return format.format(0, "minute");
    if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
    if (abs < 86400) return format.format(Math.round(seconds / 3600), "hour");
    if (abs < 86400 * 30) return format.format(Math.round(seconds / 86400), "day");
    if (abs < 86400 * 365) return format.format(Math.round(seconds / (86400 * 30)), "month");
    return format.format(Math.round(seconds / (86400 * 365)), "year");
}

/**
 * "today", "yesterday", "3 days ago": counted in calendar days, in the player's language. Orbit records when someone
 * entered a room, not when they left, so hours could be wrong by a whole visit; days are not. Empty for a missing or
 * unreadable date.
 */
export function lastSeenDay(iso: string | undefined, now: number, locale: string): string {
    if (!iso) return "";
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return "";
    const dayNumber = (t: number) => {
        const d = new Date(t);
        return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
    };
    // A clock a little ahead of ours cannot make someone seen tomorrow.
    const days = Math.min(0, dayNumber(time) - dayNumber(now));
    const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (days > -30) return format.format(days, "day");
    if (days > -365) return format.format(Math.round(days / 30), "month");
    return format.format(Math.round(days / 365), "year");
}

/**
 * When you met someone: "today", "yesterday", "3 days ago", "last week", "2 weeks ago", "last month". Empty for a
 * missing or unreadable date.
 */
export function metWhen(iso: string | undefined, now: number, locale: string): string {
    if (!iso) return "";
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return "";
    const day = (t: number) => {
        const d = new Date(t);
        return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
    };
    const days = day(time) - day(now);
    if (days > -7 || days <= -30) return lastSeenDay(iso, now, locale);
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.trunc(days / 7), "week");
}

/** Someone People lists from the friends list (a friend, or either side of a request). */
export interface ListedPerson {
    uuid: string;
    name: string;
    /** Empty for a request: a chat ID is built from the person's email, so Orbit never sends it for one. */
    chatId: string;
    /** Their Woka as Orbit draws it, bottom layer first; empty when they have none to show. */
    characterTextures?: readonly { id: string; url: string }[];
}

/**
 * The woka and its background for someone the world isn't showing right now: the layers Orbit sent with them, else their
 * saved woka by chat ID (the world's member list, else Orbit's), on the colour the game gives their name. Nothing for
 * someone not listed.
 */
export function savedLook<P>(
    person: ListedPerson | undefined,
    wokaByChatId: ReadonlyMap<string, P>,
    colourOf: (chatId: string | undefined, name: string) => string | undefined,
    fromLayers: (person: ListedPerson) => P | undefined = () => undefined
): { picture?: P; color?: string } {
    if (!person) return {};
    return {
        picture: fromLayers(person) ?? (person.chatId ? wokaByChatId.get(person.chatId) : undefined),
        color: colourOf(person.chatId || undefined, person.name),
    };
}

/**
 * The chat IDs to ask Orbit about among the people shown: not in this world (the world already draws them), with a
 * chat ID, without layers of their own (those are drawn as they are), and not asked yet. Marks them as asked.
 */
export function chatIdsToAsk(
    people: readonly ListedPerson[],
    inWorld: (uuid: string) => boolean,
    asked: Set<string>
): string[] {
    const ask: string[] = [];
    for (const person of people) {
        if (!person.chatId || person.characterTextures?.length || asked.has(person.chatId) || inWorld(person.uuid))
            continue;
        asked.add(person.chatId);
        ask.push(person.chatId);
    }
    return ask;
}
