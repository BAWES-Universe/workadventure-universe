import type {
    Catalog,
    Cursor,
    Detail,
    DiscoverCard,
    DiscoverChange,
    DiscoverPage,
    DiscoverResult,
    Format,
    Reason,
    PrivateCopy,
    Ranked,
    Rows,
    Sort,
    OwnWork,
} from "../../../common/Discover";
import { localUserStore } from "../../Connection/LocalUserStore";

export type {
    Catalog,
    Cursor,
    Detail,
    DiscoverCard,
    DiscoverChange,
    DiscoverPage,
    DiscoverStatus,
    DiscoverResult,
    Format,
    Reason,
    Shelf,
    Sort,
    Rows,
    OwnWork,
    Tag,
    TagGroup,
} from "../../../common/Discover";

async function request<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
    const token = localUserStore.getAuthToken();
    const { post } = await import("../ArtifactApi");
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    const result = await post<T>(path, body);
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    return result;
}

export const copyListed = (id: string, version: number) =>
    request<PrivateCopy>(`${encodeURIComponent(id)}/copy`, { version });
export const getDiscoverStatus = (id: string) => request<DiscoverResult>(`${encodeURIComponent(id)}/discover/status`);
export const setDiscover = (id: string, change: DiscoverChange) =>
    request<DiscoverResult>(`${encodeURIComponent(id)}/discover`, change);
export const requestReview = (itemId: string) => request<{ requested: true }>("discover/review", { itemId });
export const getCatalog = () => request<Catalog>("discover/shelves");
export const getShelves = async () => (await getCatalog()).shelves;
// An Orbit that counts stars says so on every card. A card drawn from somewhere that carries no numbers (a collection)
// still has to make its star a counted one there, so it is remembered once seen.
let counting = false;
export const countsStars = (card: DiscoverCard) => counting || card.starCounted !== undefined;
function seen<T>(answer: T, cards: (answer: T) => DiscoverCard[]): T {
    if (cards(answer).some((card) => card.starCounted !== undefined)) counting = true;
    return answer;
}
export const getPage = async (shelf: string, search: string, after?: Cursor | null, format?: Format, tag?: string) =>
    seen(
        await request<DiscoverPage>("discover/page", { shelf, search: search || undefined, after, format, tag }),
        (page) => page.items
    );
export const getStarred = async (after?: Cursor | null) =>
    seen(await request<DiscoverPage>("discover/starred", { after }), (page) => page.items);
export const getDetail = async (listingId: string) =>
    seen(await request<Detail>("discover/detail", { listingId }), (detail) => [detail.item]);
export const getListedArtifact = async (subjectId: string) =>
    seen(await request<Detail>("discover/detail", { kind: "artifact", subjectId }), (detail) => [detail.item]);
export const getListedTemplate = async (subjectId: string) =>
    seen(await request<Detail>("discover/detail", { kind: "brick_template", subjectId }), (detail) => [detail.item]);
const languageOf = (locale: string) => (locale.startsWith("ar") ? "ar" : "en");
export const getRows = async (locale: string) =>
    seen(await request<Rows>("discover/rows", { language: languageOf(locale) }), (rows) => [
        ...rows.trending,
        ...rows.fresh,
        ...rows.popular,
    ]);
export const getRanked = async (sort: Sort, shelf: string, tag: string | undefined, offset: number, locale: string) =>
    seen(
        await request<Ranked>("discover/ranked", {
            sort,
            shelf,
            tag,
            offset: offset || undefined,
            language: languageOf(locale),
        }),
        (page) => page.items
    );
export const getStats = () => request<{ items: OwnWork[] }>("discover/stats");
/** `counted` is left out for an older Orbit: it refuses a field it does not know. */
export const setStar = ({ kind, subjectId }: DiscoverCard, starred: boolean, counted?: boolean) =>
    request<{ starred: boolean; starCounted?: boolean; stars?: number }>("discover/star", {
        kind,
        subjectId,
        starred,
        public: counted,
    });
export const sendReport = (listingId: string, reason: Reason, text: string) =>
    request<{ reported: true }>("discover/report", { listingId, reason, text: text.trim() || undefined });

// An impression isn't a play. Never attach the title, maker, report or search fields.
export function measureDiscovery(action: "impression" | "open", { listingId }: DiscoverCard): void {
    if (listingId) void request("discover/measure", { listingId, action }).catch(() => undefined);
}
