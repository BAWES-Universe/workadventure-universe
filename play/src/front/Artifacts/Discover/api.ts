import type {
    Cursor,
    Detail,
    DiscoverCard,
    DiscoverPage,
    DiscoverResult,
    Format,
    Reason,
    PrivateCopy,
    Shelf,
} from "../../../common/Discover";
import { localUserStore } from "../../Connection/LocalUserStore";

export type {
    Cursor,
    Detail,
    DiscoverCard,
    DiscoverPage,
    DiscoverStatus,
    DiscoverResult,
    Format,
    Reason,
    Shelf,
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
export const setDiscover = (id: string, change: { on?: boolean; shelf?: string }) =>
    request<DiscoverResult>(`${encodeURIComponent(id)}/discover`, change);
export const requestReview = (itemId: string) => request<{ requested: true }>("discover/review", { itemId });
export const getShelves = async () => (await request<{ shelves: Shelf[] }>("discover/shelves")).shelves;
export const getPage = (shelf: string, search: string, after?: Cursor | null, format?: Format) =>
    request<DiscoverPage>("discover/page", { shelf, search: search || undefined, after, format });
export const getStarred = (after?: Cursor | null) => request<DiscoverPage>("discover/starred", { after });
export const getDetail = (listingId: string) => request<Detail>("discover/detail", { listingId });
export const getListedArtifact = (subjectId: string) =>
    request<Detail>("discover/detail", { kind: "artifact", subjectId });
export const setStar = ({ kind, subjectId }: DiscoverCard, starred: boolean) =>
    request<{ starred: boolean }>("discover/star", { kind, subjectId, starred });
export const sendReport = (listingId: string, reason: Reason, text: string) =>
    request<{ reported: true }>("discover/report", { listingId, reason, text: text.trim() || undefined });

// An impression isn't a play. Never attach the title, maker, report or search fields.
export function measureDiscovery(action: "impression" | "open", { listingId }: DiscoverCard): void {
    if (listingId) void request("discover/measure", { listingId, action }).catch(() => undefined);
}
