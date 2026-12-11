/**
 * The card a Brick's owner gets when GitHub said no to their Brick (permission card, mock approved by Khalid 7 Dec 2026). Orbit finds
 * which case it is (Universe not let into the repository, the person may only read it, or a key saved for it said no) and puts the
 * card in the tool result's `_meta` (`universe/github_access`); the Brick reads plain words beside it. No AI writes the card.
 *
 * In a bubble it is a private event (kind "github") to that person alone; in a direct message a notice with the
 * `universe.github_access` field, after the reply. The game asks Orbit where the repository stands before it offers anything, and
 * takes every address it opens from Orbit, never from the card.
 */

import { isBatchTool } from './AppActions';
import { batchCalls } from './AppBatch';

export const GITHUB_ACCESS_META = 'universe/github_access';
export const GITHUB_ACCESS_KEY = 'universe.github_access';
/** Orbit's tool that makes the person's own copy (fork) of a repository */
export const GITHUB_FORK_TOOL = 'github_fork_repo';

export type GitHubAccessCase = 'not_let_in' | 'read_only' | 'key_refused';

export interface GitHubAccessCard {
    repo: string;
    account: string;
    accountType: 'User' | 'Organization';
    case: GitHubAccessCase;
    /** The repository is in the person's own GitHub account */
    yours: boolean;
    /** Universe is on the account already, without this repository ticked */
    partly: boolean;
    /**
     * The card is for a refused Make my own copy (github_fork_repo). That always runs with the person's GitHub sign-in, never with a key saved
     * for one repository, so the game does not offer a key on this card. Set by this server from the tool that was refused.
     */
    forFork?: boolean;
}

/** An App batch action that is GitHub's (its slug starts GITHUB_). */
export function isGitHubAction(slug: string): boolean {
    return slug.trim().toUpperCase().startsWith('GITHUB_');
}

/**
 * Whether one call asks GitHub something: Universe's own GitHub tools (`github_…`) or an App batch with a GitHub action, its
 * arguments as read. Arguments that can't be read are not taken for GitHub.
 */
export function asksGitHub(name: string, args: unknown): boolean {
    if (name.trim().toLowerCase().startsWith('github_')) return true;
    if (!isBatchTool(name)) return false;
    return (batchCalls(args) ?? []).some((part) => isGitHubAction(part.slug));
}

/**
 * Whether a round of calls asked GitHub anything (the calls as the model wrote them). Only a call that was sent says GitHub's
 * earlier "no" no longer stands: AIService marks those as it sends them (`gitHubSent`), this only reads the names and arguments.
 */
export function callsGitHub(calls: ReadonlyArray<{ name: string; arguments?: string }>): boolean {
    return calls.some((call) => {
        if (!isBatchTool(call.name)) return asksGitHub(call.name, undefined);
        let args: unknown;
        try {
            args = JSON.parse(call.arguments ?? '');
        } catch {
            return false;
        }
        return asksGitHub(call.name, args);
    });
}

let lastRevision = 0;

/**
 * The revision of a card sent to a bubble: one source for every path (a reply's card and an approved call's), always above the last one,
 * even for two cards sent in the same millisecond (the game keeps a card only when its revision is newer than the one it shows).
 */
export function nextGitHubCardRevision(now: number = Date.now()): number {
    lastRevision = Math.max(now, lastRevision + 1);
    return lastRevision;
}

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const CASES: readonly string[] = ['not_let_in', 'read_only', 'key_refused'];

/**
 * The card as it comes (Orbit's, or one this server already marked), or null when it is not one. `forFork` is kept when it says true: Orbit's own card
 * has no such field, so it is set here (MCPConnector) and must survive being read again on its way to the game.
 */
export function readGitHubAccess(value: unknown): GitHubAccessCard | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (typeof raw.repo !== 'string' || !REPO.test(raw.repo)) return null;
    if (typeof raw.account !== 'string' || raw.account.toLowerCase() !== raw.repo.split('/')[0].toLowerCase()) return null;
    if (typeof raw.case !== 'string' || !CASES.includes(raw.case)) return null;
    return {
        repo: raw.repo,
        account: raw.account,
        accountType: raw.accountType === 'User' ? 'User' : 'Organization',
        case: raw.case as GitHubAccessCase,
        yours: raw.yours === true,
        partly: raw.partly === true,
        ...(raw.forFork === true ? { forFork: true } : {}),
    };
}

/** The card a tool's answer carries (see MCPConnector: only an answer of Orbit's own GitHub link carries one), or null. */
export function gitHubAccessOf(result: unknown): GitHubAccessCard | null {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
    return readGitHubAccess((result as { githubAccess?: unknown }).githubAccess);
}

/**
 * Takes the GitHub card out of a round of tool results, so the model reads only the words beside it: the newest card of the round, or
 * undefined. `keep` false drops every card (someone other than the owner asked, or the reply is for them alone elsewhere).
 */
export function takeGitHubAccess(results: ReadonlyArray<{ result?: unknown }>, keep: boolean): GitHubAccessCard | undefined {
    let card: GitHubAccessCard | undefined;
    for (const one of results) card = pluckGitHubAccess(one.result) ?? card;
    return keep ? card : undefined;
}

/**
 * Takes the card out of one tool result, and out of the answers an App batch wraps under `done` (one answer, or one per call), so the
 * model never reads it there either: the newest card found, or undefined. Everything else in the result is left as it was.
 */
export function pluckGitHubAccess(result: unknown): GitHubAccessCard | undefined {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined;
    let card: GitHubAccessCard | undefined;
    const done = (result as { done?: unknown }).done;
    for (const inner of Array.isArray(done) ? done : [done]) {
        if (inner && typeof inner === 'object' && !Array.isArray(inner) && 'githubAccess' in inner) {
            card = gitHubAccessOf(inner) ?? card;
            delete (inner as { githubAccess?: unknown }).githubAccess;
        }
    }
    if ('githubAccess' in result) {
        card = gitHubAccessOf(result) ?? card;
        delete (result as { githubAccess?: unknown }).githubAccess;
    }
    return card;
}

/** The card as a direct message's notice: other chat apps show the plain words, the game draws the card from the field. */
export function gitHubAccessContent(card: GitHubAccessCard, botName: string): Record<string, unknown> {
    const name = card.repo.split('/')[1];
    const body =
        card.case === 'read_only'
            ? `${botName} can read ${name} but can't change it for you on GitHub.`
            : card.case === 'key_refused'
            ? `The key you saved for ${name} can't do this on GitHub.`
            : `Universe isn't let into ${name} on GitHub yet.`;
    return { msgtype: 'm.notice', body, [GITHUB_ACCESS_KEY]: card };
}
