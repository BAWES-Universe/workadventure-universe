/**
 * Connect GitHub for Bricks (game #2041): what Orbit says about a person's GitHub on its app page (`github` in
 * `/api/me/apps/:id`): who it is signed in as, where Universe's GitHub app works for them, where it waits for an owner's
 * OK, and the GitHub pages to send them to. Nothing in here talks to a server, so every rule can be unit tested.
 */

export interface GitHubPlace {
    account: string;
    type: "User" | "Organization";
    /** "all" for every repo there, or how many were picked */
    repos: "all" | number;
    manageUrl: string;
}

export interface GitHubWhere {
    login: string | null;
    /** A key the person pasted is used instead of the sign-in */
    ownKey: boolean;
    places: GitHubPlace[];
    /** Organizations where the person asked for the app and an owner has not said OK yet */
    waiting: { account: string; type: "User" | "Organization" }[];
    addPlaceUrl: string;
    installUrl: string;
    ownKeyPage: string;
    /** False when GitHub could not be asked just now: the lists are empty, not known to be */
    known: boolean;
    /** Keys for just one repository each (the permission card, 7 Dec 2026): used there instead of the sign-in. Never the key itself. */
    repoKeys: GitHubRepoKey[];
}

export interface GitHubRepoKey {
    /** owner/name, as GitHub writes it in lower case */
    repo: string;
    /** The GitHub account the key belongs to, when GitHub said */
    login: string | null;
}

type Raw = Record<string, unknown>;
const isRaw = (value: unknown): value is Raw => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Only GitHub's own pages are opened from here: anything else Orbit might send is not a GitHub page. */
const gitHubPage = (value: unknown): string | undefined => {
    const url = text(value);
    if (!url) return undefined;
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" && parsed.hostname === "github.com" ? url : undefined;
    } catch {
        return undefined;
    }
};

const kind = (value: unknown): "User" | "Organization" => (value === "User" ? "User" : "Organization");

function place(value: unknown): GitHubPlace | undefined {
    if (!isRaw(value)) return undefined;
    const account = text(value.account);
    const manageUrl = gitHubPage(value.manageUrl);
    const repos =
        value.repos === "all"
            ? "all"
            : typeof value.repos === "number" && Number.isInteger(value.repos) && value.repos >= 0
            ? value.repos
            : undefined;
    if (!account || !manageUrl || repos === undefined) return undefined;
    return { account, type: value.type === "User" ? "User" : "Organization", repos, manageUrl };
}

/** `github` in `/api/me/apps/:id`; undefined when it is not there or not that (the page then shows the plain app). */
export function parseGitHubWhere(value: unknown): GitHubWhere | undefined {
    if (!isRaw(value) || !Array.isArray(value.places) || !Array.isArray(value.waiting)) return undefined;
    const addPlaceUrl = gitHubPage(value.addPlaceUrl);
    const installUrl = gitHubPage(value.installUrl);
    const ownKeyPage = gitHubPage(value.ownKeyPage);
    if (!addPlaceUrl || !installUrl || !ownKeyPage) return undefined;
    const places = value.places.map(place).filter((one): one is GitHubPlace => !!one);
    const waiting = value.waiting
        .filter(isRaw)
        .map((one) => ({ account: text(one.account) ?? "", type: kind(one.type) }))
        .filter((one) => one.account !== "");
    return {
        login: text(value.login) ?? null,
        ownKey: value.ownKey === true,
        places,
        waiting,
        addPlaceUrl,
        installUrl,
        ownKeyPage,
        known: value.known === true,
        repoKeys: Array.isArray(value.repoKeys)
            ? value.repoKeys.map(repoKey).filter((one): one is GitHubRepoKey => !!one)
            : [],
    };
}

/** owner/name as GitHub allows them: the owner's 1-39 letters, digits and dashes; the name's 1-100 letters, digits, . _ - */
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

/** A repository's full name, or undefined when it is not one. */
export function cleanRepo(value: unknown): string | undefined {
    return typeof value === "string" && REPO.test(value) ? value : undefined;
}

function repoKey(value: unknown): GitHubRepoKey | undefined {
    if (!isRaw(value)) return undefined;
    const repo = cleanRepo(value.repo);
    return repo ? { repo, login: text(value.login) ?? null } : undefined;
}

/**
 * Where one repository stands for the person's GitHub, as Orbit's `/api/me/apps/github/access` says (the permission card): in
 * (Universe is let in, nothing to do), key (a key for just this repository is saved: a Brick's next try runs with it, whatever the
 * sign-in may do), key_unreadable (a key is saved but Universe can no longer read it), waiting (the person asked the owners),
 * not_let_in, read_only (they may only read it) or unknown (GitHub could not be asked).
 */
export type GitHubAccessState = "in" | "key" | "key_unreadable" | "waiting" | "not_let_in" | "read_only" | "unknown";

export interface GitHubAccessLook {
    state: GitHubAccessState;
    repo: string;
    account: string;
    accountType: "User" | "Organization";
    yours: boolean;
    partly: boolean;
    letInUrl: string | undefined;
    keyPageUrl: string | undefined;
    shareUrl: string | undefined;
    hasKey: boolean;
    /** Which saved key that is (Orbit's hash of it, never the key): Remove sends it back, so a newer key is never removed. */
    keyId: string | undefined;
}

const STATES: readonly string[] = ["in", "key", "key_unreadable", "waiting", "not_let_in", "read_only", "unknown"];

/** Orbit's answer for one repository, or undefined when it is not that. Only GitHub's own pages are kept. */
export function parseGitHubAccess(value: unknown, repo: string): GitHubAccessLook | undefined {
    if (!isRaw(value) || typeof value.state !== "string" || !STATES.includes(value.state)) return undefined;
    const answered = cleanRepo(value.repo);
    // An answer about another repository is not this card's
    if (!answered || answered.toLowerCase() !== repo.toLowerCase()) return undefined;
    const account = text(value.account);
    if (!account || account.toLowerCase() !== answered.split("/")[0].toLowerCase()) return undefined;
    return {
        state: value.state as GitHubAccessState,
        repo: answered,
        account,
        accountType: kind(value.accountType),
        yours: value.yours === true,
        partly: value.partly === true,
        letInUrl: gitHubPage(value.letInUrl),
        keyPageUrl: gitHubPage(value.keyPageUrl),
        shareUrl: gitHubPage(value.shareUrl),
        hasKey: value.hasKey === true,
        keyId: typeof value.keyId === "string" && /^[a-f0-9]{24}$/.test(value.keyId) ? value.keyId : undefined,
    };
}

/** The install link as people read it, without https:// ("github.com/apps/bawes-universe/installations/new"). */
export const shortLink = (url: string): string => url.replace(/^https:\/\//, "");

/** A pasted key, cleaned of the spaces and line breaks a copy brings along; empty when it cannot be a key. */
export function cleanKey(value: string): string {
    const key = value.replace(/\s+/g, "");
    return key.length >= 10 && key.length <= 500 ? key : "";
}
