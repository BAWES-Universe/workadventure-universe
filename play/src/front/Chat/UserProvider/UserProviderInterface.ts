import type { Readable } from "svelte/store";
import type { PartialAnyKindOfUser } from "../Connection/ChatConnection";

export interface UserProviderInterface {
    /** Those the search finds: the rows of the People list. */
    users: Readable<PartialAnyKindOfUser[]>;
    /** The same list whatever is typed in the search: what the counts are made from. */
    allUsers: Readable<PartialAnyKindOfUser[]>;
    setFilter: (searchText: string) => Promise<void>;
    /** Reads the list again when it was read more than a couple of minutes ago. Providers that are live have nothing to do. */
    refreshIfStale?: () => Promise<void>;
}
