import { getListedArtifact, getPage, getRanked, type Cursor, type DiscoverCard, type Format, type Sort } from "./api";

export interface Query {
    shelf: string;
    search: string;
    format?: Format;
    /** One tag at a time, within the chosen category. */
    tag?: string;
    artifactId?: string;
    allNew?: boolean;
    /** A row's "See all", or a category's order. Without one a category is by popularity where Orbit can rank. */
    sort?: Sort | "new";
}
/** A newest-first page goes on from a cursor, a ranked one from how far down it is. */
export type Next = Cursor | number | null;
export interface Listing {
    items: DiscoverCard[];
    next: Next;
    ranked?: boolean;
}
export const emptyPage = (): Listing => ({ items: [], next: null });
export const fresh = (): Query => ({ shelf: "new", search: "" });
export const home = (query: Query) =>
    query.shelf === "new" &&
    !query.allNew &&
    !query.search &&
    !query.format &&
    !query.tag &&
    !query.artifactId &&
    !query.sort;

/** A category, as opposed to the front page, a search or Picks: what Popular, Trending and New sit over. */
export const category = (query: Query) =>
    query.shelf !== "new" && query.shelf !== "picks" && !query.search && !query.format && !query.artifactId;

export async function readPage(query: Query, after?: Next, locale = "en-US"): Promise<Listing> {
    if (query.artifactId) return { items: [(await getListedArtifact(query.artifactId)).item], next: null };
    const sort = query.sort ?? (category(query) ? "popular" : undefined);
    if (sort && sort !== "new" && (typeof after === "number" || !after)) {
        try {
            const page = await getRanked(sort, query.shelf, query.tag, typeof after === "number" ? after : 0, locale);
            return { ...page, ranked: true };
        } catch (error) {
            // An Orbit that cannot rank shows the category newest first, as it did before. Further down a ranked list,
            // the failure is the person's to retry.
            if (typeof after === "number") throw error;
        }
    }
    return getPage(query.shelf, query.search, typeof after === "number" ? undefined : after, query.format, query.tag);
}

export function sameItem(a: DiscoverCard, b: DiscoverCard) {
    return a.kind === b.kind && a.subjectId === b.subjectId;
}

// Publishing an update between requests can move a subject. Render only one version of it.
export function append<T extends Listing>(previous: T, page: T): T {
    return {
        ...previous,
        next: page.next,
        items: [
            ...previous.items,
            ...page.items.filter((card) => !previous.items.some((other) => sameItem(card, other))),
        ],
    };
}

// A tap in an open page can change the same card in New and Picks. Broadcast acknowledged changes
// to the mounted views only; do not keep any person's private saves in a global or persistent cache.
export interface StarState {
    starred: boolean;
    /** Only from an Orbit that counts stars. */
    starCounted?: boolean;
    stars?: number;
}
type Listener = (kind: DiscoverCard["kind"], id: string, star: StarState) => void;
const listeners = new Set<Listener>();
export function onStar(listener: Listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
export const starChanged: Listener = (kind, id, star) => {
    listeners.forEach((listener) => listener(kind, id, star));
};
/** A card takes on what a tap made of this person's star, wherever on the screen it was tapped. */
export function applyStar(card: DiscoverCard, { starred, starCounted, stars }: StarState) {
    card.starred = starred;
    // Without an answer about counting there is no count to change either
    if (starCounted === undefined) return;
    card.starCounted = starCounted;
    card.stars = stars;
}
