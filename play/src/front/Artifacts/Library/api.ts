import type { CardPictures } from "../../../common/ArtifactPictures";
import type {
    LibraryItem,
    LibraryOpened,
    LibraryRights,
    LibraryShelf,
    LibraryTeam,
    LibraryVersion,
} from "../../../common/Library";
import { localUserStore } from "../../Connection/LocalUserStore";

export type {
    LibraryItem,
    LibraryOpened,
    LibraryRights,
    LibraryShelf,
    LibraryTeam,
    LibraryVersion,
} from "../../../common/Library";

// An answer that comes back after the person signed out, or became someone else, is dropped: it is not theirs any more.
async function request<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
    const token = localUserStore.getAuthToken();
    const { post } = await import("../ArtifactApi");
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    const result = await post<T>(`library/${action}`, body);
    if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
    return result;
}

export interface Teams {
    teams: LibraryTeam[];
    left: { id: string; name: string; items: number }[];
}
export interface Page {
    items: LibraryItem[];
    next: number | null;
    you: LibraryRights;
}
export interface Check {
    action: "add" | "update" | "none";
    reason?: string;
    version: number;
    itemId?: string;
    teamVersion?: number;
    you: LibraryRights;
}
export interface Written {
    item: LibraryItem;
}

export const fetchTeams = (artifactId?: string) => request<Teams>("teams", { artifactId });
export const listItems = (
    teamId: string,
    options: { query?: string; shelfId?: string; offset?: number; includeWithdrawn?: boolean } = {}
) => request<Page>("list", { teamId, ...options });
export const listShelves = (teamId: string) =>
    request<{ shelves: LibraryShelf[]; you: LibraryRights }>("shelves", { teamId });
export const itemPicture = (itemId: string, version: number) =>
    request<{ pictures?: CardPictures }>("picture", { itemId, version });
export const openItem = (itemId: string, version?: number) => request<LibraryOpened>("open", { itemId, version });
export const listVersions = async (itemId: string) =>
    (await request<{ versions: LibraryVersion[] }>("versions", { itemId })).versions;
export const checkCopy = (teamId: string, artifactId: string, version: number) =>
    request<Check>("check", { teamId, artifactId, version });
/** A team publish counts on the person's own day. */
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** `follow`: publishing updates it too. Only to an Orbit that answered the Share panel: one from before refuses the word. */
export const addCopy = (teamId: string, artifactId: string, version: number, shelfId?: string, follow?: boolean) =>
    request<Written>("add", { teamId, artifactId, version, shelfId, follow, timeZone: browserZone() });
export const followCopy = (itemId: string) => request("follow", { itemId, timeZone: browserZone() });
export const updateCopy = (itemId: string, version: number, teamVersion?: number) =>
    request<Written>("update", { itemId, version, teamVersion, timeZone: browserZone() });
export const withdrawCopy = (itemId: string) => request("withdraw", { itemId });
export const restoreCopy = (itemId: string) => request("restore", { itemId });
export const reportCopy = (itemId: string) => request("report", { itemId });
export const clearReports = (itemId: string) => request("clearReports", { itemId });
export const createShelf = (teamId: string, name: string) => request("createShelf", { teamId, name });
export const placeOnShelf = (shelfId: string, itemId: string) => request("place", { shelfId, itemId });
export const removeFromShelf = (shelfId: string, itemId: string) => request("unplace", { shelfId, itemId });
export const orderShelf = (shelfId: string, itemIds: string[]) => request("order", { shelfId, itemIds });

/** The code Orbit refused with ("shelf_full"), or "offline". */
export const codeOf = (error: unknown): string => (error as { code?: string })?.code ?? "failed";
