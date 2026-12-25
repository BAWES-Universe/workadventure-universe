import type { Readable } from "svelte/store";
import { get, writable } from "svelte/store";
import type { OpenKind, OpenPlaces, OpenSort } from "./OrbitPlaces";
import { readOpenPlaces } from "./OrbitPlaces";

/** The places open to everyone, read a page at a time. What was last read of a list shows at once when it is opened again. */
export interface OpenList {
    status: "loading" | "ready" | "failed";
    places: OpenPlaces | undefined;
    /** There are more of them than are shown. */
    more: boolean;
}

export interface OpenListStore extends Readable<OpenList> {
    refresh(): Promise<void>;
    /** Adds the next page to the ones shown. */
    readOn(): Promise<void>;
}

function joined(before: OpenPlaces, next: OpenPlaces): OpenPlaces {
    const known = new Set(before.places.map(({ id }) => id));
    // One that moved down the list meanwhile is on both pages.
    if (before.kind === "rooms" && next.kind === "rooms") {
        return { ...next, places: [...before.places, ...next.places.filter(({ id }) => !known.has(id))] };
    }
    if (before.kind === "worlds" && next.kind === "worlds") {
        return { ...next, places: [...before.places, ...next.places.filter(({ id }) => !known.has(id))] };
    }
    if (before.kind === "universes" && next.kind === "universes") {
        return { ...next, places: [...before.places, ...next.places.filter(({ id }) => !known.has(id))] };
    }
    return next;
}

function createList(kind: OpenKind, sort: OpenSort): OpenListStore {
    const list = writable<OpenList>({ status: "loading", places: undefined, more: false });
    let page = 1;
    let reads = 0;

    async function read(wanted: number): Promise<void> {
        const mine = ++reads;
        list.update((state) => ({ ...state, status: "loading" }));
        try {
            const next = await readOpenPlaces(kind, sort, wanted);
            if (mine !== reads) return;
            page = wanted;
            const before = get(list).places;
            list.set({
                status: "ready",
                places: before && wanted > 1 ? joined(before, next) : next,
                // A page can be a few places short: some were made private since the list was made.
                more: next.places.length > 0 && wanted * PAGE_SIZE < next.total,
            });
        } catch (error) {
            console.info("Could not read the open places", error);
            if (mine === reads) list.update((state) => ({ ...state, status: "failed" }));
        }
    }
    return {
        subscribe: list.subscribe,
        refresh: () => read(1),
        async readOn() {
            const { status, more } = get(list);
            if (status !== "loading" && more) await read(page + 1);
        },
    };
}

/** As many as Orbit answers with at once (lib/open-places.ts there). */
const PAGE_SIZE = 24;
const lists = new Map<string, OpenListStore>();

export function openPlacesOf(kind: OpenKind, sort: OpenSort): OpenListStore {
    const key = `${kind}:${sort}`;
    const list = lists.get(key) ?? createList(kind, sort);
    lists.set(key, list);
    return list;
}
