/**
 * The team Libraries as the Share panel reads and writes them. After every write, and after a failed one, they are read
 * again: what the panel says is what the server holds, not what was asked for.
 */
import { writable } from "svelte/store";
import type { LibraryTeam } from "../../../common/Library";
import { localUserStore } from "../../Connection/LocalUserStore";

export type TeamsModel = {
    state: "loading" | "ready" | "failed";
    teams: LibraryTeam[];
    /** This Orbit keeps a Library up to date with Publish. One from before the panel does not: it is not asked to. */
    modern: boolean;
    pending?: string;
    /** Why a team's last write did not happen, by team: one that worked says nothing about another that did not. */
    refused: Record<string, string>;
    /** What each team read so far is called, so a refusal can still be named when the next read fails. */
    names: Record<string, string>;
};

type Client = {
    panel: (artifactId: string) => Promise<{ teams: LibraryTeam[] }>;
    teams: (artifactId: string) => Promise<{ teams: LibraryTeam[] }>;
    add: (teamId: string, artifactId: string, version: number, follow: boolean) => Promise<unknown>;
    follow: (itemId: string) => Promise<unknown>;
    update: (itemId: string, version: number, teamVersion: number) => Promise<unknown>;
    remove: (itemId: string) => Promise<unknown>;
    changed: () => void;
};

// Loaded on use, once: the panel reads as it opens and may write right after. A load that failed is tried again.
let loading: Promise<Client> | undefined;
function client(): Promise<Client> {
    return (loading ??= loadClient().catch((error: unknown) => {
        loading = undefined;
        throw error;
    }));
}

async function loadClient(): Promise<Client> {
    const [api, { libraryChanged }, { post }] = await Promise.all([
        import("../Library/api"),
        import("../Library/state"),
        import("../ArtifactApi"),
    ]);
    return {
        panel: async (artifactId) => {
            const token = localUserStore.getAuthToken();
            const answer = await post<{ teams: LibraryTeam[] }>(`${encodeURIComponent(artifactId)}/panel`, {});
            // An answer that comes back after the person became someone else is not theirs
            if (token !== localUserStore.getAuthToken()) throw new Error("Session changed");
            return answer;
        },
        teams: (artifactId) => api.fetchTeams(artifactId),
        add: (teamId, artifactId, version, follow) =>
            api.addCopy(teamId, artifactId, version, undefined, follow || undefined),
        follow: (itemId) => api.followCopy(itemId),
        update: (itemId, version, teamVersion) => api.updateCopy(itemId, version, teamVersion),
        remove: (itemId) => api.withdrawCopy(itemId),
        changed: libraryChanged,
    };
}

const statusOf = (error: unknown) =>
    error && typeof error === "object" && "status" in error ? error.status : undefined;
const codeOf = (error: unknown) =>
    error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "failed";

export function panelTeams(artifactId: string, api: () => Promise<Client> = client) {
    let current: TeamsModel = { state: "loading", teams: [], modern: false, refused: {}, names: {} };
    const { subscribe, set } = writable<TeamsModel>(current);
    let turn = 0;
    function patch(changes: Partial<TeamsModel>) {
        current = { ...current, ...changes };
        set(current);
    }

    async function load() {
        const mine = ++turn;
        try {
            const it = await api();
            let answer: { teams: LibraryTeam[] };
            let modern = true;
            try {
                answer = await it.panel(artifactId);
            } catch (error) {
                // Not there: an Orbit from before the panel. Anything else is a failure, and nothing is guessed from it.
                if (statusOf(error) !== 404) throw error;
                answer = await it.teams(artifactId);
                modern = false;
            }
            const names = Object.fromEntries(answer.teams.map((team) => [team.id, team.name]));
            if (mine === turn) {
                patch({ state: "ready", teams: answer.teams, modern, names: { ...current.names, ...names } });
            }
        } catch (error) {
            console.warn("Could not read the team Libraries for Share", error);
            if (mine === turn) patch({ state: "failed", teams: [] });
        }
    }

    /** One write at a time; a second tap while it is on its way does nothing. */
    async function write(teamId: string, ask: (it: Client) => Promise<unknown>): Promise<boolean> {
        if (current.pending) return false;
        const others = Object.fromEntries(Object.entries(current.refused).filter(([id]) => id !== teamId));
        patch({ pending: teamId, refused: others });
        let done = false;
        let changed: (() => void) | undefined;
        try {
            const it = await api();
            changed = it.changed;
            await ask(it);
            done = true;
        } catch (error) {
            patch({ refused: { ...current.refused, [teamId]: codeOf(error) } });
        }
        await load();
        patch({ pending: undefined });
        changed?.();
        return done;
    }

    const copyOf = (teamId: string) => current.teams.find((team) => team.id === teamId)?.copy;

    return {
        subscribe,
        load,
        add: (teamId: string, version: number) =>
            write(teamId, (it) => it.add(teamId, artifactId, version, current.modern)),
        keepUpdated: (teamId: string) => {
            const copy = copyOf(teamId);
            return copy ? write(teamId, (it) => it.follow(copy.itemId)) : Promise.resolve(false);
        },
        /** `held`: the copy as it was when several were asked at once, so a read that fails in between skips none. */
        update: (teamId: string, version: number, held?: LibraryTeam["copy"]) => {
            const copy = copyOf(teamId) ?? held;
            return copy
                ? write(teamId, (it) => it.update(copy.itemId, version, copy.latestVersion))
                : Promise.resolve(false);
        },
        remove: (teamId: string) => {
            const copy = copyOf(teamId);
            return copy ? write(teamId, (it) => it.remove(copy.itemId)) : Promise.resolve(false);
        },
    };
}
export type PanelTeams = ReturnType<typeof panelTeams>;
