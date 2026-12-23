import type { Readable } from "svelte/store";
import { derived, readable } from "svelte/store";
import { z } from "zod";
import { sameRoom } from "../Chat/Components/Room/DirectChat/PartnerNowIn";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { exploreStore } from "../Stores/ExploreStore";
import type { WhoIsHere } from "../Stores/WhoIsHereStore";
import { whoIsHereStore } from "../Stores/WhoIsHereStore";
import type { HomePlace } from "./HomePlace";
import { homePlaceStore } from "./HomePlace";
import { lookingInStore } from "./LookIn";
import type { PlaceRoom } from "./OrbitPlaces";
import { myPlacesStore, roomUrlOf } from "./OrbitPlaces";

/**
 * The places with someone in them right now, as this person may see it: Orbit's live view, which leaves out rooms they
 * cannot enter and people who do not share where they are with them. Without Orbit, the universe's own rooms.
 */

const named = z.object({ id: z.string(), name: z.string() });
const livePerson = z.object({
    uuid: z.string(),
    name: z.string(),
    woka: z.array(z.string()).catch([]),
    status: z.enum(["online", "busy", "away"]).catch("online"),
    you: z.boolean().catch(false),
    friend: z.boolean().catch(false),
    /** You may write to them without asking first: a friend, or someone you share a universe with. */
    reachable: z.boolean().catch(false),
    /** Where to write to them. Orbit says it of the ones you may write to. */
    chatId: z.string().optional(),
});
const liveRoom = z.object({
    roomId: z.string(),
    name: z.string(),
    world: named,
    universe: named,
    playPath: z.string().startsWith("/@/"),
    count: z.number().catch(0),
    bots: z.number().catch(0),
    people: z.array(livePerson).catch([]),
});
const liveView = z.discriminatedUnion("available", [
    z.object({
        available: z.literal(true),
        places: z.array(liveRoom),
        people: z.array(livePerson.extend({ place: liveRoom.pick({ name: true, playPath: true }) })).catch([]),
    }),
    z.object({ available: z.literal(false) }),
]);
type LiveRoom = z.infer<typeof liveRoom>;
export type LivePerson = z.infer<typeof livePerson>;

export interface LivePlace {
    url: string;
    name: string;
    /** Orbit's id of the room, for its star. */
    roomId?: string;
    universe?: { id: string; name: string };
    /** Everyone in it, this player too once they are in. */
    count: number;
    /** The others this person may know about, friends first. */
    people: LivePerson[];
    /** This player is in it. */
    you?: boolean;
    bricks?: number;
}

export interface LiveNow {
    /** Orbit answered. */
    known: boolean;
    places: LivePlace[];
    /** Where each person is, by account id. */
    whereIs: ReadonlyMap<string, { name: string; url: string }>;
}

const NOTHING: LiveNow = { known: false, places: [], whereIs: new Map() };
const READ_EVERY_MS = 20_000;

function toPlace(room: LiveRoom): LivePlace {
    const people = room.people.filter((person) => !person.you).sort((a, b) => Number(b.friend) - Number(a.friend));
    // Whether this player is in a room is known here first: Orbit still counts them in the one they just left.
    const me = room.people.some((person) => person.you) ? 1 : 0;
    return {
        url: roomUrlOf(room.playPath),
        name: room.name,
        roomId: room.roomId,
        universe: room.universe,
        count: Math.max(people.length, room.count - me),
        people,
        bricks: room.bots,
    };
}

/** Read again and again while something on screen shows it, and at once when the person comes back to the page. */
const directoryStore: Readable<LiveNow> = readable<LiveNow>(NOTHING, (set) => {
    let over = false;
    let asked = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function read(): Promise<void> {
        clearTimeout(timer);
        if (document.visibilityState === "visible" && botApiService.isInitialized()) {
            asked = true;
            const answer = liveView.safeParse(await botApiService.getLiveView());
            if (over) return;
            if (answer.success && answer.data.available) {
                set({
                    known: true,
                    places: answer.data.places.map(toPlace),
                    whereIs: new Map(
                        answer.data.people.map((person) => [
                            person.uuid,
                            { name: person.place.name, url: roomUrlOf(person.place.playPath) },
                        ])
                    ),
                });
            }
        }
        clearTimeout(timer);
        timer = setTimeout(readAgain, READ_EVERY_MS);
    }
    function readAgain(): void {
        read().catch((error: unknown) => console.error(error));
    }

    readAgain();
    const stopWaiting = botApiService.onInitialize(() => {
        if (!asked) readAgain();
    });
    document.addEventListener("visibilitychange", readAgain);
    return () => {
        over = true;
        clearTimeout(timer);
        stopWaiting();
        document.removeEventListener("visibilitychange", readAgain);
    };
});

/** The live places with the room on screen as it is this moment, and the ones with nobody in them left out. */
export function withRoomOnScreen(
    places: LivePlace[],
    { roomUrl, roomName, here }: WhoIsHere,
    lookingIn: boolean
): LivePlace[] {
    const you = !lookingIn;
    const others = places.filter((place) => !sameRoom(place.url, roomUrl));
    if (roomUrl === undefined) return others.filter((place) => place.count > 0);
    const known = places.find((place) => sameRoom(place.url, roomUrl));
    const onScreen: LivePlace = {
        ...(known ?? { name: roomName ?? "", people: [] }),
        url: roomUrl,
        // Everyone listed in the room, the player too once they are in. Someone who may not be listed is not counted.
        count: here?.people ?? (known?.count ?? 0) + (you ? 1 : 0),
        bricks: here?.bots ?? known?.bricks,
        you,
    };
    return [onScreen, ...others].filter((place) => place.count > 0);
}

/** Who is where. Without Orbit, how many are in the universe's own rooms. */
export const liveNowStore: Readable<LiveNow> = derived(
    [directoryStore, exploreStore, whoIsHereStore, lookingInStore],
    ([$directory, $explore, $here, $lookingIn]) => {
        const around = ($explore.universe?.worlds ?? []).flatMap((world) =>
            world.rooms.map(
                (room): LivePlace => ({ url: room.roomUrl, name: room.name, count: room.peopleNow ?? 0, people: [] })
            )
        );
        return {
            ...$directory,
            places: withRoomOnScreen($directory.known ? $directory.places : around, $here, $lookingIn),
        };
    }
);

/** Everyone in a room this person may enter: the same number wherever it is said. */
export const livePeopleCountStore: Readable<number> = derived(liveNowStore, ({ places }) =>
    places.reduce((sum, { count }) => sum + count, 0)
);

/** What the rows of live places show at most. */
const WINDOWS_SHOWN = 8;

export interface PlaceWindow extends LivePlace {
    /** The place the player is in, or was in last. */
    mine: boolean;
}

export interface PlaceWindowsContext {
    mine: HomePlace | undefined;
    live: LivePlace[];
    /** Rooms to go on with when few places are live: starred, then recent. */
    known: LivePlace[];
}

export function fullestFirst(places: LivePlace[]): LivePlace[] {
    return [...places].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** The places in the order they are shown: your own, the fullest ones, then places you know with nobody in them. */
export function placeWindows({ mine, live, known }: PlaceWindowsContext): PlaceWindow[] {
    const windows: PlaceWindow[] = [];
    const add = (place: LivePlace, isMine: boolean) => {
        if (windows.length < WINDOWS_SHOWN && !windows.some((shown) => sameRoom(shown.url, place.url))) {
            windows.push({ ...place, mine: isMine });
        }
    };
    if (mine) {
        const seen = live.find((place) => sameRoom(place.url, mine.url));
        const kept = known.find((place) => sameRoom(place.url, mine.url));
        add(
            {
                ...(seen ?? kept ?? { people: [], count: 0 }),
                url: mine.url,
                name: mine.name || seen?.name || kept?.name || "",
            },
            true
        );
    }
    fullestFirst(live).forEach((place) => add(place, false));
    known.forEach((place) => add(place, false));
    return windows;
}

/** A room you know, as a place with nobody known to be in it. */
export function quietPlace(room: PlaceRoom): LivePlace {
    return {
        url: roomUrlOf(room.playPath),
        name: room.name,
        roomId: room.id,
        universe: room.universe,
        count: 0,
        people: [],
    };
}

export const placeWindowsStore: Readable<PlaceWindow[]> = derived(
    [homePlaceStore, liveNowStore, myPlacesStore],
    ([$mine, $live, { places }]) =>
        placeWindows({
            mine: $mine,
            live: $live.places,
            known: [...(places?.recent ?? []), ...(places?.starred ?? [])].map(quietPlace),
        })
);
