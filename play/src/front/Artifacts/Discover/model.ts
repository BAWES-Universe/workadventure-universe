import { getListedArtifact, getPage, type Cursor, type DiscoverCard, type DiscoverPage, type Format } from "./api";

export interface Query {
    shelf: string;
    search: string;
    format?: Format;
    /** One tag at a time, within the chosen category. */
    tag?: string;
    artifactId?: string;
    allNew?: boolean;
}
export const emptyPage = (): DiscoverPage => ({ items: [], next: null });
export const fresh = (): Query => ({ shelf: "new", search: "" });
export const home = (query: Query) =>
    query.shelf === "new" && !query.allNew && !query.search && !query.format && !query.tag && !query.artifactId;

export async function readPage(query: Query, after?: Cursor | null): Promise<DiscoverPage> {
    if (query.artifactId) return { items: [(await getListedArtifact(query.artifactId)).item], next: null };
    return getPage(query.shelf, query.search, after, query.format, query.tag);
}

export function sameItem(a: DiscoverCard, b: DiscoverCard) {
    return a.kind === b.kind && a.subjectId === b.subjectId;
}

// Publishing an update between requests can move a subject. Render only one version of it.
export function append(previous: DiscoverPage, page: DiscoverPage): DiscoverPage {
    return {
        next: page.next,
        items: [
            ...previous.items,
            ...page.items.filter((card) => !previous.items.some((other) => sameItem(card, other))),
        ],
    };
}

// A tap in an open page can change the same card in New and Picks. Broadcast acknowledged changes
// to the mounted views only; do not keep any person's private saves in a global or persistent cache.
type Listener = (kind: DiscoverCard["kind"], id: string, starred: boolean) => void;
const listeners = new Set<Listener>();
export function onStar(listener: Listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
export const starChanged: Listener = (kind, id, starred) => {
    listeners.forEach((listener) => listener(kind, id, starred));
};
