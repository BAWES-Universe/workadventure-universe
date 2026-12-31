/**
 * What the Share panel says, worked out from what the server last confirmed (new Share panel, Khalid 31 Dec 2026). Nothing in
 * here reads a store or talks to a server, so every rule can be unit tested. A privacy line is never said from what was only
 * asked for.
 */
import type { LibraryTeam } from "../../../common/Library";
import type { DiscoverStatus, Shelf } from "../Discover/api";
import type { PublishState } from "../publishState";

/** A team whose Library holds this creation. */
export type Holder = LibraryTeam & { copy: NonNullable<LibraryTeam["copy"]> };

export const holders = (teams: LibraryTeam[]): Holder[] => teams.filter((team): team is Holder => !!team.copy);

/** The version the Library should hold: what is published, or the latest while no link shows a fixed version. */
const target = (publication: PublishState, latest: number) =>
    publication.kind === "published" ? publication.version : latest;

/** Whether the team's copy is older than what its maker has for it. */
export function behind(team: Holder, publication: PublishState, latest: number): boolean {
    if (team.copy.behind !== undefined) return team.copy.behind;
    const held = team.copy.sourceVersion;
    return held !== null && held < target(publication, latest);
}

export type Access =
    | { kind: "link"; published: "published" | "notPublished" | "live" }
    | { kind: "chat" }
    /** Nobody but the owner, and the teams whose Library holds it. `teams` undefined: not known, so "Just you" is not claimed. */
    | { kind: "off"; teams: Holder[] | undefined };

export function accessOf(input: {
    openScope: string | undefined;
    publication: PublishState;
    /** The owner is in the nearby chat it was made in. */
    inItsChat: boolean;
    teams: LibraryTeam[] | undefined;
}): Access {
    const { openScope, publication } = input;
    if (openScope === "link" || openScope === "public") {
        return {
            kind: "link",
            published:
                publication.kind === "published" ? "published" : publication.kind === "live" ? "live" : "notPublished",
        };
    }
    if (openScope === "chat" && input.inItsChat) return { kind: "chat" };
    return { kind: "off", teams: input.teams && holders(input.teams) };
}

export type Strip =
    /** Published, with newer changes: Publish updates the link and each Library that follows. */
    | { kind: "publish"; teams: Holder[]; leavesDiscover: boolean }
    /** No link, and a Library holds an older version: Update never opens a link. */
    | { kind: "update"; teams: Holder[] }
    /** Published, and a Library that follows did not take it: only that one is asked again. */
    | { kind: "retry"; teams: Holder[] }
    /** An older page whose link shows every change. */
    | { kind: "live" };

export function stripOf(input: {
    openScope: string | undefined;
    publication: PublishState;
    latest: number;
    teams: LibraryTeam[] | undefined;
    status: DiscoverStatus | undefined;
}): Strip | undefined {
    const { publication, latest } = input;
    // Only the person who added a copy may update it
    const mine = holders(input.teams ?? []).filter((team) => team.copy.mine);
    if (publication.kind === "published") {
        // A Library that does not follow is not updated by Publish, so it is never named
        const following = mine.filter((team) => team.copy.follows === true);
        if (publication.changes) {
            const listed = !!input.status?.on && ["on_discover", "checking"].includes(input.status.state);
            return { kind: "publish", teams: following, leavesDiscover: listed };
        }
        const failed = following.filter((team) => behind(team, publication, latest));
        return failed.length ? { kind: "retry", teams: failed } : undefined;
    }
    if (publication.kind === "live") return { kind: "live" };
    if (input.openScope === "link" || input.openScope === "public") return undefined;
    const older = mine.filter((team) => team.copy.follows !== false && behind(team, publication, latest));
    return older.length ? { kind: "update", teams: older } : undefined;
}

export type DiscoverRow =
    | { kind: "loading" }
    | { kind: "unknown" }
    /** Not asked for: "Everyone can find it", with Add. */
    | { kind: "off" }
    | { kind: "checking"; slow: boolean }
    | { kind: "on"; shelf: string | undefined }
    | { kind: "notListed" };

export function discoverRowOf(input: {
    status: DiscoverStatus | undefined;
    problem: string | undefined;
    delayed: boolean | undefined;
    publication: PublishState;
    shelves: Shelf[];
    language: "en" | "ar";
}): DiscoverRow {
    const { status, publication } = input;
    if (!status) return input.problem ? { kind: "unknown" } : { kind: "loading" };
    // Asked for and not published any more: nothing is listed or being checked, and Add publishes it again
    if (!status.on || (publication.kind !== "published" && !status.held)) return { kind: "off" };
    if (status.held) return { kind: "notListed" };
    switch (status.state) {
        case "checking":
            return { kind: "checking", slow: !!input.delayed };
        case "on_discover": {
            const id = status.shelf.chosen ?? "new";
            return { kind: "on", shelf: input.shelves.find((shelf) => shelf.id === id)?.label[input.language] };
        }
        case "cant_verify":
            return status.reason?.code === "check_unavailable"
                ? { kind: "checking", slow: true }
                : { kind: "notListed" };
        default:
            return { kind: "notListed" };
    }
}

/** Which "See why" page a finding gets. Each cause has its own words and its own fix. */
export type Why =
    /** Part of it could not be read: not a broken rule. */
    | { kind: "unread"; what: "code" | "embed" | "long"; fix: true }
    | { kind: "secret" }
    | { kind: "held" }
    /** Said in the server's own line; `fix`: a Brick can change what causes it. */
    | { kind: "reason"; fix: boolean };

/** Causes a new version from the maker's Brick can remove. A sound or a video that could not be checked is not one. */
const FIXABLE = ["policy", "does_not_load", "details_missing", "too_large", "cover_mismatch"];
const UNREAD: Record<string, "code" | "embed" | "long"> = {
    partly_read_code: "code",
    partly_read_embed: "embed",
    partly_read_long: "long",
};

export function whyOf(status: DiscoverStatus): Why {
    if (status.held) return { kind: "held" };
    const code = status.reason?.code ?? "";
    if (code in UNREAD) return { kind: "unread", what: UNREAD[code], fix: true };
    if (code === "secret_found") return { kind: "secret" };
    return { kind: "reason", fix: FIXABLE.includes(code) };
}

/** What stops and what stays when the link is taken back. Only what is true is listed. */
export function stopOf(input: {
    openScope: string | undefined;
    publication: PublishState;
    status: DiscoverStatus | undefined;
    teams: LibraryTeam[] | undefined;
}): { link: boolean; discover: boolean; keeps: Holder[]; ask: boolean } {
    const byLink = input.openScope === "link" || input.openScope === "public";
    const link = byLink && (input.publication.kind === "published" || input.publication.kind === "live");
    const discover = !!input.status?.on && ["on_discover", "checking"].includes(input.status.state);
    return { link, discover, keeps: holders(input.teams ?? []), ask: link || discover };
}
