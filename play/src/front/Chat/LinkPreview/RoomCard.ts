/**
 * A Universe room link in chat: what it points at, what Orbit says the reader may see of the room, and who the card
 * says is there.
 */

/** A room link on this game's own address. */
export interface RoomLink {
    /** The link as sent: what Visit goes to (its `#` part is where in the room to arrive). */
    url: string;
    /** `/@/universe/world/room`, what Orbit is asked about. */
    path: string;
}

const ROOM_PATH = /^\/@\/[^/]+\/[^/]+\/[^/]+\/?$/;

/**
 * The room a link points at, or undefined when it is anything else. A link with a `?` part, or carrying an email
 * invitation, is not a plain room link and is left as it is: visiting it would act on what it carries.
 */
export function readRoomLink(url: string, gameOrigin: string): RoomLink | undefined {
    let parsed: URL;
    try {
        // The message box writes "&" as "&amp;"
        parsed = new URL(url.replace(/&amp;/g, "&"));
    } catch {
        return undefined;
    }
    if (parsed.origin !== gameOrigin || parsed.username || parsed.search) return undefined;
    if (!ROOM_PATH.test(parsed.pathname) || parsed.hash.includes("emailInvite=")) return undefined;
    return { url: parsed.href, path: parsed.pathname.replace(/\/$/, "") };
}

function pathOf(address: string): string | undefined {
    try {
        return decodeURIComponent(new URL(address).pathname).replace(/\/+$/, "");
    } catch {
        return undefined;
    }
}

/** Whether two room addresses are the same room, however each spells its path. */
export function sameRoom(a: string | undefined, b: string | undefined): boolean {
    if (!a || !b) return false;
    const path = pathOf(a);
    return path !== undefined && path === pathOf(b);
}

/**
 * Whether a link points at a spot in its room ("meet me at the stage"), so that visiting it moves you even when you
 * are in the room already. "#start" is the way in every room has, which the share menu writes on a plain room link.
 */
export function pointsAtSpot(url: string): boolean {
    const spot = url.split("#")[1] ?? "";
    return spot !== "" && spot !== "start";
}

/**
 * Whether the card a Brick's reply already draws (of `cardedUrl`) stands for this link too: the same room, and not a
 * spot in it that the Brick's card would not take you to.
 */
export function cardedAlready(cardedUrl: string | undefined, linkUrl: string): boolean {
    return sameRoom(cardedUrl, linkUrl) && !pointsAtSpot(linkUrl);
}

/** Orbit's answer about a room link. */
export type RoomCardAnswer =
    | {
          status: "open";
          roomId: string;
          room: string;
          world: string;
          universe: string;
          /** A picture somebody made of the room's map. */
          pictureUrl: string | undefined;
          /** The file the room opens, to draw a picture from when there is none. */
          mapUrl: string | undefined;
      }
    /** No such room, or the reader may not enter it: Orbit does not say which. */
    | { status: "unavailable" }
    /** The same, for a guest. */
    | { status: "sign_in" };

const NAME_MAX = 120;

const nameOf = (value: unknown): string => {
    const name = (value as { name?: unknown } | null)?.name;
    return typeof name === "string" ? name.trim().slice(0, NAME_MAX) : "";
};

function urlOf(value: unknown, protocols: string[]): string | undefined {
    if (typeof value !== "string") return undefined;
    try {
        return protocols.includes(new URL(value).protocol) ? value : undefined;
    } catch {
        return undefined;
    }
}

/** Orbit's answer, or undefined when it is not one. */
export function parseRoomCardAnswer(value: unknown): RoomCardAnswer | undefined {
    const answer = value as {
        status?: unknown;
        room?: { id?: unknown };
        world?: unknown;
        universe?: unknown;
        pictureUrl?: unknown;
        mapUrl?: unknown;
    } | null;
    if (answer?.status === "unavailable" || answer?.status === "sign_in") return { status: answer.status };
    if (answer?.status !== "open") return undefined;
    const roomId = answer.room?.id;
    const room = nameOf(answer.room);
    if (typeof roomId !== "string" || !room) return undefined;
    return {
        status: "open",
        roomId,
        room,
        world: nameOf(answer.world),
        universe: nameOf(answer.universe),
        pictureUrl: urlOf(answer.pictureUrl, ["https:"]),
        // Read as the game itself reads it, so plain http works where the whole game runs on it
        mapUrl: urlOf(answer.mapUrl, ["https:", "http:"]),
    };
}

export interface RoomPerson {
    uuid: string;
    name: string;
    /** The avatar's pictures, bottom to top. */
    woka: string[];
    you: boolean;
    friend: boolean;
}

/** Who is in a room now, as Orbit's live view shows it to the reader. */
export interface RoomPresence {
    /** People (guests too, never Bricks), the reader included while they are there. */
    count: number;
    /** Those the reader may see by name. */
    people: RoomPerson[];
}

const EMPTY: RoomPresence = { count: 0, people: [] };

/**
 * One room of Orbit's live view (GET /api/live). Undefined when there is no view to read, which is not the same as an
 * empty room: the card then says nothing about who is there.
 */
export function presenceIn(view: unknown, roomId: string): RoomPresence | undefined {
    const live = view as { available?: unknown; places?: unknown; botRooms?: unknown } | null;
    if (live?.available !== true || !Array.isArray(live.places)) return undefined;
    const rooms: unknown[] = [...live.places, ...(Array.isArray(live.botRooms) ? live.botRooms : [])];
    const place = rooms.find((entry) => (entry as { roomId?: unknown } | null)?.roomId === roomId) as
        | { count?: unknown; people?: unknown }
        | undefined;
    if (!place) return EMPTY;
    const people = (Array.isArray(place.people) ? place.people : []).flatMap((entry) => {
        const person = entry as Partial<RoomPerson> | null;
        if (typeof person?.uuid !== "string" || typeof person.name !== "string") return [];
        return [
            {
                uuid: person.uuid,
                name: person.name.slice(0, NAME_MAX),
                woka: Array.isArray(person.woka) ? person.woka.filter((url) => typeof url === "string") : [],
                you: person.you === true,
                friend: person.friend === true,
            },
        ];
    });
    return { count: typeof place.count === "number" ? place.count : people.length, people };
}

/** The others there, the one who sent the link first (when known), then friends, then as Orbit orders them. */
export function othersInOrder(people: RoomPerson[], senderUuid: string | undefined): RoomPerson[] {
    const rank = (person: RoomPerson) => (person.uuid === senderUuid ? 0 : person.friend ? 1 : 2);
    return people.filter((person) => !person.you).sort((a, b) => rank(a) - rank(b));
}

/** What the card says about who is there. */
export type HereLine =
    | { kind: "nobody" }
    /** Only the reader, or only people without a name to show: the number on the card says it. */
    | { kind: "none" }
    | { kind: "names"; names: string[] }
    /** `rest`: how many more are there than are named. */
    | { kind: "andOthers"; names: string[]; rest: number };

export function hereLine(presence: RoomPresence, senderUuid: string | undefined): HereLine {
    if (presence.count === 0) return { kind: "nobody" };
    const others = othersInOrder(presence.people, senderUuid);
    if (others.length === 0) return { kind: "none" };
    const you = presence.people.some((person) => person.you) ? 1 : 0;
    const total = Math.max(others.length, presence.count - you);
    if (total === others.length && total <= 3) return { kind: "names", names: others.map((person) => person.name) };
    const names = others.slice(0, 2).map((person) => person.name);
    return { kind: "andOthers", names, rest: total - names.length };
}
