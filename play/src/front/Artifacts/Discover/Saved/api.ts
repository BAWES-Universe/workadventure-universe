import type { Collection, Entry, GalleryEndpoint, Maker, Profile, Subject } from "../../../../common/SavedGallery";
import { savedWords } from "../../../../i18n/savedGallery";
import { localUserStore } from "../../../Connection/LocalUserStore";
import type { ArtifactChat } from "../../ArtifactApi";
import type { DiscoverCard } from "../api";

export type { Collection, Entry, Maker, Profile, Subject };
export type Versioned = Subject & { version: number };

async function read<T>(path: GalleryEndpoint, data: Record<string, unknown>): Promise<T> {
    const token = localUserStore.getAuthToken();
    const { post } = await import("../../ArtifactApi");
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    const answer = await post<T>(path, data);
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    return answer;
}

export const listCollections = async (action: "mine" | "curated") =>
    (await read<{ collections: Collection[] }>("collections", { action })).collections;

type Change =
    | { action: "get" | "publish" | "private"; id: string }
    | { action: "create"; title: string; intro: string }
    | { action: "rename"; id: string; title: string; intro: string }
    | { action: "reorder"; id: string; order: Subject[] }
    | ({ action: "add"; id: string; chat?: ArtifactChat } & Versioned)
    | ({ action: "replace"; id: string; listingId?: string; epoch?: number } & Versioned)
    | ({ action: "remove"; id: string } & Subject);
export const collectionRequest = async (change: Change) =>
    (await read<{ collection: Collection }>("collections", change)).collection;

export const deleteCollection = (id: string) => read<{ deleted: true }>("collections", { action: "delete", id });

/** Which words say why Orbit refused a change. Without a reason it knows, it only says that nothing was saved. */
export function refusal(error: unknown): "publicRule" | "changed" | "full" | "tooMany" | "notSaved" {
    const code = (error as { code?: string } | undefined)?.code;
    if (code === "not_listed") return "publicRule";
    if (code === "changed" || code === "full") return code;
    return code === "too_many" ? "tooMany" : "notSaved";
}

/** The version the owner saved and the newer one there is now, when Orbit names one. */
export function versions({ version, savedVersion, newerVersion }: Entry) {
    const saved = savedVersion ?? version;
    const newer = newerVersion ?? version;
    return newer > saved ? { saved, newer } : undefined;
}

export function sameSubject(item: Subject, other: Subject) {
    return item.kind === other.kind && item.subjectId === other.subjectId;
}

/** What the owner looked at before they accept a replacement. */
export type Reviewed = Pick<Entry, "kind" | "subjectId" | "version" | "listingId" | "epoch">;

export function sameReview(reviewed: Reviewed | undefined, entry: Entry) {
    return (
        !!reviewed &&
        sameSubject(reviewed, entry) &&
        reviewed.version === entry.version &&
        reviewed.listingId === entry.listingId &&
        reviewed.epoch === entry.epoch
    );
}

export function has(collection: Collection, item: Subject) {
    return collection.entries.some((entry) => sameSubject(item, entry));
}

export function toggleEntry(collection: Collection, { kind, subjectId, version }: Versioned, chat?: ArtifactChat) {
    const id = collection.id;
    return collectionRequest(
        has(collection, { kind, subjectId })
            ? { action: "remove", id, kind, subjectId }
            : { action: "add", id, kind, subjectId, version, chat }
    );
}

export function move(collection: Collection, index: number, direction: 1 | -1) {
    const order = collection.entries.map(({ kind, subjectId }) => ({ kind, subjectId }));
    const target = index + direction;
    if (!order[index] || !order[target]) return;
    [order[index], order[target]] = [order[target], order[index]];
    return collectionRequest({ action: "reorder", id: collection.id, order });
}

export function asCard(entry: Entry): DiscoverCard {
    const { kind, subjectId, version, title, listingId, artifactKind, makerName, makerHandle, brickName } = entry;
    return {
        kind,
        subjectId,
        version,
        title,
        listingId: listingId ?? "",
        artifactKind,
        makerName,
        makerHandle,
        brickName,
        listedAt: "",
        shelfId: null,
        starred: entry.starred ?? false,
    };
}

export const makerPage = async (
    action: { action: "get"; handle: string } | { action: "visit"; userId: string } | { action: "preview" }
) => (await read<{ maker: Maker }>("makers", action)).maker;

export const makerSettings = async (action: { action: "me" | "disable" } | ({ action: "save" } & Profile)) =>
    (await read<{ profile: Profile | null }>("makers", action)).profile;

export function itemCount(collection: Collection, locale: string) {
    const count = collection.entries.length;
    const words = savedWords(locale);
    if (count === 1) return words.oneItem;
    if (count === 2) return words.twoItems;
    const form = new Intl.PluralRules(locale).select(count);
    return (form === "few" ? words.fewItems : words.items).replace("{n}", count.toLocaleString(locale));
}

type Shared = { collection: Collection } | { maker: Maker };

/** The address of a public page, once Orbit has said that it is still public. */
async function publicAddress(resource: Shared): Promise<string> {
    const { ADMIN_URL } = await import("../../../Enum/EnvironmentVariable");
    if (!ADMIN_URL) throw new Error("Orbit unavailable");
    const origin = ADMIN_URL.replace(/\/+$/, "");
    if ("collection" in resource) {
        const { state, id } = resource.collection;
        if (state !== "public") throw new Error("Not public");
        const latest = await collectionRequest({ action: "get", id });
        if (latest.id !== id || latest.state !== "public") throw new Error("Not public");
        return origin + "/collections/" + encodeURIComponent(id);
    }
    const { handle } = resource.maker;
    await makerPage({ action: "get", handle });
    return origin + "/makers/" + encodeURIComponent(handle);
}

/**
 * Copies the address, and answers it with whether the copy worked. It rejects when the page is not public any more.
 * Safari only lets a page copy while the tap is being handled, so the copy starts before Orbit is asked and is handed
 * the address when it comes. Nothing may be awaited before that.
 */
export async function copyPublicAddress(resource: Shared): Promise<{ address: string; copied: boolean }> {
    const asked = publicAddress(resource);
    let copying: Promise<boolean>;
    try {
        const text = asked.then((address) => new Blob([address], { type: "text/plain" }));
        // The caller hears of a refusal from `asked`
        text.catch(() => undefined);
        copying = navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).then(
            () => true,
            () => false
        );
    } catch {
        copying = Promise.resolve(false);
    }
    const address = await asked;
    if (await copying) return { address, copied: true };
    // A browser that cannot copy what it is still waiting for
    try {
        await navigator.clipboard.writeText(address);
        return { address, copied: true };
    } catch {
        return { address, copied: false };
    }
}

export function imageSource(layer: string): string | undefined {
    try {
        const url = new URL(layer);
        if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
    } catch {
        // A missing layer never prevents access to a public page.
    }
    return;
}
