import { get, writable } from "svelte/store";
import { homeNavShownStore } from "../../Home/HomePanelStore";
import { localUserStore } from "../../Connection/LocalUserStore";
import type { LibraryTeam } from "../../../common/Library";

/** The team whose Library is on show in the window, for the row above it. */
export const libraryHeader = writable<{ team?: string } | undefined>(undefined);
/** A one-shot ask to show the Library in Your artifacts, on a team when one is named. */
export const libraryDestination = writable<{ teamId?: string } | undefined>(undefined);
/** Counts the changes made to a team's copies here, so a list on show reads them again. */
export const libraryChanges = writable(0);
export const libraryChanged = () => libraryChanges.update((n) => n + 1);

export function showLibrary(teamId?: string): void {
    if (teamId !== undefined && get(homeNavShownStore)) {
        // With the tabs, a team's Library is on its universe's own page (UniversePage.svelte).
        void import("../../Home/HomeUniverse").then(({ homeUniverseStore }) =>
            homeUniverseStore.open({ id: teamId, name: "" }, "library")
        );
        return;
    }
    void import("../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        libraryDestination.set({ teamId });
    });
}

// What this person's browser remembers about the Library. Nothing here is sent anywhere: nobody sees who read what.
const key = (name: string) => `library:${name}:${localUserStore.getLocalUser()?.uuid ?? ""}`;
function read(name: string): string | undefined {
    try {
        return localStorage.getItem(key(name)) ?? undefined;
    } catch {
        return undefined;
    }
}
function write(name: string, value: string): void {
    try {
        localStorage.setItem(key(name), value);
    } catch {
        // The Library works without storage
    }
}

/** The universe of the room the person is in: a team's slug. */
export function roomUniverse(path: string = window.location.pathname): string | undefined {
    return /^\/@\/([^/]+)\//.exec(path)?.[1];
}

/** The team to show first: the room's own team, else the one looked at last, else the first. */
export function defaultTeam(teams: LibraryTeam[], slug = roomUniverse()): LibraryTeam | undefined {
    const last = read("team");
    return teams.find((t) => t.slug === slug) ?? teams.find((t) => t.id === last) ?? teams[0];
}
export const rememberTeam = (teamId: string) => write("team", teamId);

const NEW_FOR_MS = 7 * 86_400_000;
const seen = (): string[] => {
    try {
        const list = JSON.parse(read("seen") ?? "[]") as unknown;
        return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
    } catch {
        return [];
    }
};
const mark = (item: { id: string; latestVersion: number }) => `${item.id}:${item.latestVersion}`;
/** Changed in the last week, not by this person, and not opened by them since. */
export function isNew(
    item: { id: string; latestVersion: number; updatedAt: string; mine?: boolean },
    now = Date.now()
): boolean {
    return !item.mine && now - Date.parse(item.updatedAt) < NEW_FOR_MS && !seen().includes(mark(item));
}
export function markSeen(item: { id: string; latestVersion: number }): void {
    const list = seen().filter((entry) => !entry.startsWith(`${item.id}:`));
    write("seen", JSON.stringify([...list, mark(item)].slice(-500)));
}

/** The note about a team someone left is shown once. */
export const wasTold = (teamId: string) => read(`left:${teamId}`) === "1";
export const told = (teamId: string) => write(`left:${teamId}`, "1");
