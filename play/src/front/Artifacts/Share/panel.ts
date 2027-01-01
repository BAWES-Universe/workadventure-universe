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

/**
 * Who can open it, as the panel says it. Shared by link with nothing published, the link opens for nobody, so the page reads
 * as one that is not shared: its chat can still open it there, and nobody else can.
 */
export function shownScopeOf(openScope: string | undefined, publication: PublishState): string | undefined {
    const byLink = openScope === "link" || openScope === "public";
    return byLink && publication.kind !== "published" && publication.kind !== "live" ? "chat" : openScope;
}

export type Access =
    | { kind: "link"; published: "published" | "live" }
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
    const { publication } = input;
    const openScope = shownScopeOf(input.openScope, publication);
    if (openScope === "link" || openScope === "public") {
        return { kind: "link", published: publication.kind === "live" ? "live" : "published" };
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
    | { kind: "secret" }
    | { kind: "held" }
    /** A broken rule, named in words of its own. */
    | { kind: "rule"; rule: Rule; fix: true }
    /** Said in the server's own line, so a reason with no page of its own still reads; `fix`: a Brick can change its cause. */
    | { kind: "reason"; fix: boolean };

const RULES = {
    policy_scam: "scam",
    policy_hate: "hate",
    policy_violence: "violence",
    policy_sexual: "sexual",
} as const;
export type Rule = (typeof RULES)[keyof typeof RULES];

/**
 * Causes a new version from the maker's Brick can remove, and the words each is asked with: a Brick cannot publish, so
 * these name only what is wrong. A sound or a video that could not be checked is not one.
 */
const FIXABLE = {
    policy: "causePolicy",
    policy_scam: "causeScam",
    policy_hate: "causeHate",
    policy_violence: "causeViolence",
    policy_sexual: "causeSexual",
    does_not_load: "causeDoesNotLoad",
    cover_mismatch: "causeCoverMismatch",
    details_missing: "causeDetailsMissing",
    too_large: "causeTooLarge",
    // An Orbit that still holds a page back for what it could not read: a Brick can bring that into the page
    partly_read_code: "causeCode",
    partly_read_embed: "causeEmbed",
    partly_read_long: "causeLong",
} as const;

export const causeOf = (code: string | undefined) =>
    code && Object.prototype.hasOwnProperty.call(FIXABLE, code) ? FIXABLE[code as keyof typeof FIXABLE] : undefined;

export function whyOf(status: DiscoverStatus): Why {
    if (status.held) return { kind: "held" };
    const code = status.reason?.code ?? "";
    if (code === "secret_found") return { kind: "secret" };
    if (Object.prototype.hasOwnProperty.call(RULES, code))
        return { kind: "rule", rule: RULES[code as keyof typeof RULES], fix: true };
    return { kind: "reason", fix: !!causeOf(code) };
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
