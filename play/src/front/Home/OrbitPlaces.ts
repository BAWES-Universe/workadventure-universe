import { z } from "zod";
import { writable } from "svelte/store";
import { botApiService } from "../external-modules/bots/services/BotApiService";

/**
 * What Orbit knows about a person's places: the universes they belong to, the rooms they starred and were in lately, one
 * universe's rooms, and a search over what they may enter.
 */

const named = z.object({ id: z.string(), name: z.string() });

/** How busy a place is: counts and times, never who was there. */
const numbers = z.object({
    visits: z.number().catch(0),
    /** The hour most visits began in, in UTC. */
    peakHourUtc: z.number().int().min(0).max(23).nullable().catch(null),
});
const placeRoom = named.merge(numbers).extend({
    description: z.string().nullish(),
    world: named,
    universe: named,
    playPath: z.string().startsWith("/@/"),
    stars: z.number().catch(0),
    starred: z.boolean().catch(false),
    /** Anyone may walk in. */
    open: z.boolean().catch(true),
    /** When you were last there, and when anybody was. */
    yourLastVisit: z.string().nullable().catch(null),
    lastVisit: z.string().nullable().catch(null),
});
const placeUniverse = named.extend({
    roles: z.array(z.string()).catch([]),
    owner: z.boolean().catch(false),
    rooms: z.number().catch(0),
    members: z.number().catch(0),
    stars: z.number().catch(0),
    starred: z.boolean().catch(false),
    /** Not only for members. */
    open: z.boolean().catch(true),
});
const universePage = placeUniverse.partial({ rooms: true }).extend({
    description: z.string().nullish(),
    runBy: z.string().nullish(),
    visitsThisWeek: z.number().catch(0),
    /** Where it stands among the public universes by visits this week. */
    rank: z.object({ position: z.number(), of: z.number() }).nullable().catch(null),
    /** You may invite people to it. */
    canInvite: z.boolean().catch(false),
});
const placeWorld = named.extend({
    description: z.string().nullish(),
    /** Not only for members. */
    open: z.boolean().catch(true),
    /** You may make rooms in it. */
    canBuild: z.boolean().catch(false),
    members: z.number().catch(0),
    stars: z.number().catch(0),
    peakHourUtc: numbers.shape.peakHourUtc,
    rooms: z.array(placeRoom),
});
/** What one may do about someone, as Orbit says it (lib/contact.ts there). */
export const rights = {
    /** A friend, or someone in a universe with you. */
    known: z.boolean().catch(false),
    /** You may write to them without asking first. */
    reachable: z.boolean().catch(false),
    /** You may ask them over. */
    invitable: z.boolean().catch(false),
};
const placePerson = named.extend({
    uuid: z.string(),
    woka: z.array(z.string()).catch([]),
    friend: z.boolean().catch(false),
    ...rights,
    /** Where to write to them. Orbit says it of the ones you may write to. */
    chatId: z.string().optional(),
});

const myPlaces = z.object({
    universes: z.array(placeUniverse),
    starred: z.array(placeRoom),
    recent: z.array(placeRoom),
    /** Rooms you may change. */
    yours: z.array(placeRoom).catch([]),
    /** One of the people who run Universe itself. */
    staff: z.boolean().catch(false),
    /** Of the places open to everyone, the rooms visited most and how many places there are. */
    popular: z.array(placeRoom).catch([]),
    open: z
        .object({ rooms: z.number(), worlds: z.number(), universes: z.number() })
        .catch({ rooms: 0, worlds: 0, universes: 0 }),
});
const universePlaces = z.object({
    universe: universePage,
    worlds: z.array(placeWorld),
});
const openPlace = named.merge(numbers).extend({
    description: z.string().nullish(),
    stars: z.number().catch(0),
    starred: z.boolean().catch(false),
    featured: z.boolean().catch(false),
    /** Where its most visited room is, whose map is its picture. */
    picture: z.string().startsWith("/@/").nullable().catch(null),
});
const openWorld = openPlace.extend({ universe: named, rooms: z.number().catch(0) });
const openUniverse = openPlace.extend({ worlds: z.number().catch(0), members: z.number().catch(0) });
const openPlaces = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("rooms"), total: z.number(), places: z.array(placeRoom) }),
    z.object({ kind: z.literal("worlds"), total: z.number(), places: z.array(openWorld) }),
    z.object({ kind: z.literal("universes"), total: z.number(), places: z.array(openUniverse) }),
]);
const foundPlaces = z.object({
    universes: z.array(placeUniverse),
    rooms: z.array(placeRoom),
    people: z.array(placePerson),
});

export type PlaceRoom = z.infer<typeof placeRoom>;
export type PlaceUniverse = z.infer<typeof placeUniverse>;
export type PlacePerson = z.infer<typeof placePerson>;
export type MyPlaces = z.infer<typeof myPlaces>;
export type UniversePlaces = z.infer<typeof universePlaces>;
export type FoundPlaces = z.infer<typeof foundPlaces>;
export type OpenWorld = z.infer<typeof openWorld>;
export type OpenUniverse = z.infer<typeof openUniverse>;
export type OpenPlaces = z.infer<typeof openPlaces>;
export type OpenKind = OpenPlaces["kind"];
export type OpenSort = "popular" | "new" | "live";

export function roomUrlOf(playPath: string): string {
    return new URL(playPath, window.location.origin).toString();
}

export interface MyPlacesState {
    status: "loading" | "ready" | "failed";
    /** What was last read stays while it is read again, and when it can't be. */
    places: MyPlaces | undefined;
}

const state = writable<MyPlacesState>({ status: "loading", places: undefined });
let reads = 0;

export const myPlacesStore = {
    subscribe: state.subscribe,
    async refresh(): Promise<void> {
        const mine = ++reads;
        state.update(({ places }) => ({ status: "loading", places }));
        try {
            const places = myPlaces.parse(await botApiService.getMyPlaces());
            if (mine === reads) state.set({ status: "ready", places });
        } catch (error) {
            console.info("Could not read your places", error);
            if (mine === reads) state.update(({ places }) => ({ status: "failed", places }));
        }
    },
};

export async function readUniverse(id: string): Promise<UniversePlaces> {
    return universePlaces.parse(await botApiService.getMyPlaces({ universe: id }));
}

/** One room you may enter, by its address. Undefined for any other. */
export async function readRoom(url: string): Promise<PlaceRoom | undefined> {
    const answer = z
        .object({ room: placeRoom.nullable() })
        .parse(await botApiService.getMyPlaces({ room: new URL(url).pathname }));
    return answer.room ?? undefined;
}

export async function searchPlaces(search: string): Promise<FoundPlaces> {
    return foundPlaces.parse(await botApiService.getMyPlaces({ search }));
}

/** One page of the places open to everyone, the first being 1. */
export async function readOpenPlaces(kind: OpenKind, sort: OpenSort, page: number): Promise<OpenPlaces> {
    return openPlaces.parse(await botApiService.getMyPlaces({ open: { kind, sort, page } }));
}

export type StarredKind = "room" | "world" | "universe";

/** Star a place, or take the star back. The lists follow once it is saved. */
export async function starPlace(kind: StarredKind, id: string, starred: boolean): Promise<void> {
    if (kind === "room") await botApiService.starRoom(id, starred);
    else if (kind === "world") await botApiService.starWorld(id, starred);
    else await botApiService.starUniverse(id, starred);
    await myPlacesStore.refresh();
}

const ROLE_WORDS = ["owner", "admin", "editor", "member"] as const;
export type RoleWord = (typeof ROLE_WORDS)[number];

/** The one role to name for a universe: the highest, in the words the app has for it. */
export function roleIn(universe: Pick<PlaceUniverse, "owner" | "roles">): RoleWord | undefined {
    if (universe.owner) return "owner";
    const roles = universe.roles.map((role) => role.toLowerCase());
    return ROLE_WORDS.find((word) => roles.includes(word)) ?? (roles.length > 0 ? "member" : undefined);
}

/** The word the app has for one role of a universe. Undefined for a role of its own making. */
export function givenRoleWord({ key }: { key: string }): RoleWord | undefined {
    return ROLE_WORDS.find((word) => word === key);
}
