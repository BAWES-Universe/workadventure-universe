import type {
    ShowcaseAudience,
    ShowcaseCandidate,
    ShowcaseEntry,
    ShowcaseLeft,
    ShowcaseOffered,
    ShowcaseOpened,
    ShowcaseView,
    Subject,
} from "../../../../common/SavedGallery";
import { showcaseWords } from "../../../../i18n/showcase";
import { localUserStore } from "../../../Connection/LocalUserStore";
import { asCard, type Collection } from "../Saved/api";
import type { DiscoverCard } from "../api";

export type {
    ShowcaseAudience,
    ShowcaseCandidate,
    ShowcaseEntry,
    ShowcaseLeft,
    ShowcaseOffered,
    ShowcaseOpened,
    ShowcaseView,
};
export type ShowcaseCollection = ShowcaseView["collections"][number];

async function send<T>(data: Record<string, unknown>): Promise<T> {
    const token = localUserStore.getAuthToken();
    const { post } = await import("../../ArtifactApi");
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    const answer = await post<T>("showcases", data);
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    return answer;
}

export const getShowcase = async (at: { universeId: string } | { roomUrl: string }) =>
    (await send<{ showcase: ShowcaseView | null }>({ action: "get", ...at })).showcase;

export const getCandidates = (universeId: string, collectionId?: string) =>
    send<{ items: ShowcaseCandidate[]; total: number }>({
        action: "candidates",
        universeId,
        ...(collectionId ? { collectionId } : {}),
    });

export type Change =
    | { action: "open" | "close" }
    | { action: "save"; intro: string; entries: string[]; removed: string[]; collections: string[] }
    | { action: "createCollection"; title: string; intro: string; audience: ShowcaseAudience }
    | {
          action: "saveCollection";
          collectionId: string;
          title: string;
          intro: string;
          entries: string[];
          removed: string[];
      }
    | { action: "deleteCollection"; collectionId: string }
    | ({ action: "offer"; collectionId?: string; audience: ShowcaseAudience; version: number } & Subject)
    | { action: "answer"; entryId: string; collectionId: string | null; add: boolean }
    | { action: "takeBack" | "takeOut" | "update"; entryId: string };

/** Every change answers the Showcase as it now is, so the screen never guesses. */
export const changeShowcase = (universeId: string, change: Change) =>
    send<{ showcase: ShowcaseView | null; createdId?: string }>({ universeId, ...change });

/** A members-only entry's version for this member's one opening. */
export const openShowcaseEntry = async (universeId: string, entryId: string) =>
    (await send<{ opened: ShowcaseOpened }>({ action: "openEntry", universeId, entryId })).opened;

export const getLeftBehind = async () => (await send<{ left: ShowcaseLeft[] }>({ action: "left" })).left;

export const showcaseCard = (entry: ShowcaseEntry): DiscoverCard => asCard(entry);

/** A Showcase, or one of its collections, in the shape the collection pictures and share sheet draw. */
export function asCollection(
    view: ShowcaseView,
    title: string,
    intro: string,
    entries: ShowcaseEntry[],
    key: string
): Collection {
    return { curated: false, id: key, title, intro, state: "public", ownerName: view.universeName, entries };
}

/** "8 items", with the Arabic forms for one, two, a few and many. */
export function workCount(count: number, locale: string) {
    const words = showcaseWords(locale);
    if (count === 1) return words.oneItem;
    if (count === 2) return words.twoItems;
    const form = new Intl.PluralRules(locale).select(count);
    return (form === "few" ? words.fewItems : words.items).replace("{n}", count.toLocaleString(locale));
}

/** The entries of one collection, in its order. */
export function collectionEntries(view: ShowcaseView, collection: ShowcaseCollection): ShowcaseEntry[] {
    const byId = new Map(view.entries.map((entry) => [entry.entryId, entry]));
    return collection.entryIds.flatMap((entryId) => byId.get(entryId) ?? []);
}

/** Who sees a Showcase's page, or one of its collections. */
export function seenBy(view: ShowcaseView, collection?: ShowcaseCollection): ShowcaseAudience {
    if (collection) return collection.audience ?? "anyone";
    return view.membersOnly ? "members" : "anyone";
}

/**
 * The address of a Showcase or collection, once Orbit has said that it is still on show. A public one has a web page. One for
 * members only has none, so its link opens it in the game, where the reader is asked who they are.
 */
export async function showcaseAddress(universeId: string, collectionId?: string): Promise<string> {
    const view = await getShowcase({ universeId });
    const collection = collectionId ? view?.collections.find((one) => one.id === collectionId) : undefined;
    if (!view?.open || (collectionId && (!collection || (collection.state && !collection.earlier))))
        throw new Error("Not public");
    if (seenBy(view, collection) === "members") {
        const inside = collectionId ? "&collection=" + encodeURIComponent(collectionId) : "";
        return `${window.location.origin}/#discover=1&showcase=${encodeURIComponent(universeId)}${inside}&view=1`;
    }
    const { ADMIN_URL } = await import("../../../Enum/EnvironmentVariable");
    if (!ADMIN_URL) throw new Error("Orbit unavailable");
    const path = ADMIN_URL.replace(/\/+$/, "") + "/showcase/" + encodeURIComponent(universeId);
    return collectionId ? path + "/" + encodeURIComponent(collectionId) : path;
}

export type Refusal = "notListed" | "changed" | "full" | "tooMany" | "removed" | "notSaved";
/** Which words say why a change was refused. Without a reason it knows, it only says that nothing was saved. */
export function refusal(error: unknown): Refusal {
    const code = (error as { code?: string } | undefined)?.code;
    if (code === "not_listed") return "notListed";
    if (code === "changed" || code === "full" || code === "removed") return code;
    return code === "too_many" ? "tooMany" : "notSaved";
}
