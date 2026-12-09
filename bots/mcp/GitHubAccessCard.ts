/**
 * The card a Brick's owner gets when GitHub said no to their Brick (permission card, mock approved by Khalid 7 Dec 2026). Orbit finds
 * which case it is (Universe not let into the repository, the person may only read it, or a key saved for it said no) and puts the
 * card in the tool result's `_meta` (`universe/github_access`); the Brick reads plain words beside it. No AI writes the card.
 *
 * In a bubble it is a private event (kind "github") to that person alone; in a direct message a notice with the
 * `universe.github_access` field, after the reply. The game asks Orbit where the repository stands before it offers anything, and
 * takes every address it opens from Orbit, never from the card.
 */

export const GITHUB_ACCESS_META = 'universe/github_access';
export const GITHUB_ACCESS_KEY = 'universe.github_access';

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
}

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const CASES: readonly string[] = ['not_let_in', 'read_only', 'key_refused'];

/** The card as Orbit sent it, or null when it is not one. */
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
    for (const one of results) {
        const result = one.result;
        if (!result || typeof result !== 'object' || Array.isArray(result) || !('githubAccess' in result)) continue;
        card = gitHubAccessOf(result) ?? card;
        delete (result as { githubAccess?: unknown }).githubAccess;
    }
    return keep ? card : undefined;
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
