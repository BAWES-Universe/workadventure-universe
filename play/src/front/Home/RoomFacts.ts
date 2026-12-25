import type { Readable } from "svelte/store";
import { derived, get, readable, writable } from "svelte/store";
import LL from "../../i18n/i18n-svelte";
import { sameRoom } from "../Chat/Components/Room/DirectChat/PartnerNowIn";
import { homeToastStore } from "./HomeToast";
import type { PlaceRoom, StarredKind, UniversePlaces } from "./OrbitPlaces";
import { myPlacesStore, readRoom, readUniverse, roomUrlOf, starPlace } from "./OrbitPlaces";

/** What Orbit knows about one room: its stars and visits, its line of text, and the universe it is part of. */
export function roomFacts(url: string): Readable<PlaceRoom | undefined> {
    const asked = readable<PlaceRoom | undefined>(undefined, (set) => {
        let over = false;
        readRoom(url)
            .then((room) => {
                if (!over) set(room);
            })
            .catch((error: unknown) => console.info("Could not read about this room", error));
        return () => (over = true);
    });
    return derived([asked, myPlacesStore], ([$asked, { places }]) => {
        const lists = places ? [places.starred, places.recent, places.yours, places.popular] : [];
        return $asked ?? lists.flat().find((room) => sameRoom(roomUrlOf(room.playPath), url));
    });
}

export interface UniverseRead {
    status: "loading" | "ready" | "failed";
    /** What was last read of it shows at once, and is read again. */
    places: UniversePlaces | undefined;
}
const universesRead = new Map<string, UniversePlaces>();

/** One universe with its worlds and rooms. */
export function universeOf(id: string): Readable<UniverseRead> {
    const last = { places: universesRead.get(id) };
    return readable<UniverseRead>({ status: "loading", ...last }, (set) => {
        let over = false;
        readUniverse(id)
            .then((places) => {
                universesRead.set(id, places);
                if (!over) set({ status: "ready", places });
            })
            .catch((error: unknown) => {
                console.info("Could not read this universe", error);
                if (!over) set({ status: "failed", ...last });
            });
        return () => (over = true);
    });
}

type Starred = Pick<PlaceRoom, "id" | "stars" | "starred">;

/** The stars given and taken back since the page is open: every list that shows the place says so at once. */
const starsGivenStore = writable<ReadonlyMap<string, boolean>>(new Map());

/** A place's stars, with what was done about them here. */
export const starsOfStore: Readable<(place: Starred) => { starred: boolean; stars: number }> = derived(
    starsGivenStore,
    ($given) => (place: Starred) => {
        const starred = $given.get(place.id) ?? place.starred;
        return { starred, stars: Math.max(0, place.stars + Number(starred) - Number(place.starred)) };
    }
);

/** Gives a place its star, or takes it back, and says so. */
export async function toggleStar(place: Starred, kind: StarredKind = "room"): Promise<void> {
    const words = get(LL).home.place;
    const { starred } = get(starsOfStore)(place);
    try {
        await starPlace(kind, place.id, !starred);
        starsGivenStore.update((given) => new Map(given).set(place.id, !starred));
        homeToastStore.show(starred ? words.starTaken() : words.starSaved());
    } catch (error) {
        console.warn("Could not change the star", error);
        homeToastStore.show(words.starFailed());
    }
}

/** A universe's link is the one of its first room that anyone may walk in. */
export function universeLink(places: UniversePlaces | undefined): string | undefined {
    const room = places?.worlds.flatMap((world) => (world.open ? world.rooms : [])).find(({ open }) => open);
    return room && roomUrlOf(room.playPath);
}

export async function copyUniverseLink(link: string): Promise<void> {
    const words = get(LL).home.space;
    try {
        await navigator.clipboard.writeText(link);
        homeToastStore.show(words.linkCopied());
    } catch (error) {
        // Nothing to copy with: it shows, to be copied by hand.
        console.warn("Could not copy the link", error);
        homeToastStore.show(link);
    }
}
