import { cleanRepo, type GitHubAccessLook } from "../Bricks/Apps/GitHub";
import { botIdFromChatId } from "./BotChatStatus";

/**
 * The card a Brick shows its owner when GitHub said no to it (permission card, mock approved by Khalid 7 Dec 2026): Universe is
 * not let into the repository, the person may only read it, or the key saved for it said no. Orbit works out which and puts it
 * on the tool's answer; the bot server passes it on. In nearby chat it comes as a private event of the bot (kind "github"); in
 * direct messages as the `universe.github_access` field of the bot's notice. Only a bot may send it; no AI writes it. The card
 * holds no address: before it offers anything the game asks Orbit where the repository stands, and opens only Orbit's pages.
 */
export const BOT_GITHUB_ACCESS_KEY = "universe.github_access";

export type GitHubAccessCase = "not_let_in" | "read_only" | "key_refused";

export interface BotGitHubAccess {
    botId: string;
    botName: string;
    repo: string;
    account: string;
    accountType: "User" | "Organization";
    case: GitHubAccessCase;
    /** The repository is in the person's own GitHub account */
    yours: boolean;
    /** Universe is on the account already, without this repository ticked */
    partly: boolean;
    /** The card is for a refused Make my own copy: that runs on the person's GitHub sign-in only, so no key for one repository helps */
    forFork?: boolean;
}

const CASES: readonly string[] = ["not_let_in", "read_only", "key_refused"];
const NAME_MAX = 120;

/** A card as the bot sends it, or undefined when it is not one. */
export function parseBotGitHubAccess(value: unknown, botId: string, botName: string): BotGitHubAccess | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value) || !botId) return undefined;
    const raw = value as Record<string, unknown>;
    const repo = cleanRepo(raw.repo);
    if (!repo) return undefined;
    const account = typeof raw.account === "string" ? raw.account : "";
    // The account is the repository's owner, never another name
    if (account.toLowerCase() !== repo.split("/")[0].toLowerCase()) return undefined;
    if (typeof raw.case !== "string" || !CASES.includes(raw.case)) return undefined;
    return {
        botId,
        botName: botName.trim().slice(0, NAME_MAX),
        repo,
        account,
        accountType: raw.accountType === "User" ? "User" : "Organization",
        case: raw.case as GitHubAccessCase,
        yours: raw.yours === true,
        partly: raw.partly === true,
        ...(raw.forFork === true ? { forFork: true } : {}),
    };
}

/** The card a bubble's private event carries (its body is the card as JSON). */
export function parseNearbyGitHubAccess(body: string, botId: string, botName: string): BotGitHubAccess | undefined {
    try {
        return parseBotGitHubAccess(JSON.parse(body), botId, botName);
    } catch {
        return undefined;
    }
}

/** The card a bot's direct message notice carries, or undefined when it has none or is not from a bot. */
export function readBotGitHubAccess(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    botName: string
): BotGitHubAccess | undefined {
    const botId = botIdFromChatId(sender);
    if (!botId || content.msgtype !== "m.notice") return undefined;
    return parseBotGitHubAccess(content[BOT_GITHUB_ACCESS_KEY], botId, botName);
}

/** The repository's own name, as the card says it ("universe-ux" for BAWES-Universe/universe-ux). */
export function repoName(repo: string): string {
    return repo.split("/")[1] ?? repo;
}

/**
 * What the card shows, from the bot's card and what Orbit says now (undefined while it is asked, null when it can't be):
 * - checking: nothing works until Orbit answered, so an old card never offers a fix that is done;
 * - offer: let Universe in, or a key for just this repository;
 * - waiting: the person asked the owners (GitHub's own request), with a link to send them;
 * - read_only: their GitHub may only read it: their own copy instead;
 * - key_refused: the key saved for it can't do this: a new key, or let Universe in;
 * - in: it opened while the card was shown (or a key was saved from it): the Brick carries on;
 * - gone: it was open already when the card was first shown: nothing to offer, the card closes;
 * - unknown: GitHub or Orbit couldn't be asked: the card says so and offers what Orbit gave.
 */
export type GitHubCardView = "checking" | "offer" | "waiting" | "read_only" | "key_refused" | "in" | "gone" | "unknown";

export function gitHubCardView(
    card: Pick<BotGitHubAccess, "case">,
    look: GitHubAccessLook | null | undefined,
    seen: { needed: boolean; saved: boolean; refusedKeyId?: string }
): GitHubCardView {
    // A key saved from this card is in, whatever was looked up: a card that gives the dock away and comes back (no look yet, and none
    // asked once it is saved) shows it so, with its continue controls, instead of waiting on a look that never comes
    if (seen.saved) return "in";
    if (look === undefined) return "checking";
    if (look === null) return card.case === "read_only" ? "read_only" : "unknown";
    // The key saved for it is still the one GitHub said no to, or one Universe can no longer read: a Brick's next try runs with that
    // key (not the sign-in), so nothing is "in" until it is replaced or removed
    if (look.state === "key_unreadable") return "key_refused";
    // Unless the key saved now is another one than the card first saw (replaced in another tab or on the Apps page)
    const replaced = !!seen.refusedKeyId && !!look.keyId && look.keyId !== seen.refusedKeyId;
    if (card.case === "key_refused" && look.state === "key" && !replaced) return "key_refused";
    if (look.state === "in" || look.state === "key") return seen.needed ? "in" : "gone";
    if (look.state === "waiting") return "waiting";
    if (look.state === "read_only") return "read_only";
    if (look.state === "not_let_in") return "offer";
    return card.case === "read_only" ? "read_only" : card.case === "key_refused" ? "key_refused" : "unknown";
}

/**
 * The saved key a key_refused card holds as the one GitHub said no to: the first key Orbit names, whether Universe can still read it
 * or not. Another key saved later (another tab, the Apps page) is then a new way in, never taken for the refused one.
 */
export function refusedKeyOf(
    card: Pick<BotGitHubAccess, "case">,
    look: GitHubAccessLook | null | undefined,
    current: string | undefined
): string | undefined {
    if (current !== undefined || card.case !== "key_refused") return current;
    return look?.state === "key" || look?.state === "key_unreadable" ? look.keyId : undefined;
}

/**
 * Whether the card offers a key for just this repository: only where a key can be the way in (the sign-in is refused, the key saved
 * is refused, or GitHub couldn't be asked), and never for a refused Make my own copy, which always runs on the person's sign-in.
 */
export function offersKey(
    card: Pick<BotGitHubAccess, "forFork">,
    look: GitHubAccessLook | null | undefined,
    view: GitHubCardView
): boolean {
    if (card.forFork) return false;
    return !!look?.keyPageUrl && (view === "offer" || view === "key_refused" || view === "unknown");
}

/** Whether the card offers the person's own copy: never for a repository in their own account (there is nothing to copy from). */
export function offersOwnCopy(
    card: Pick<BotGitHubAccess, "yours">,
    look: GitHubAccessLook | null | undefined
): boolean {
    return !(look?.yours ?? card.yours);
}

/**
 * What the person sends the Brick from the card, in their name: plain words it reads like anything they type. In a direct
 * message they name the repository in full (owner/name), so the Brick can't take a same-named one under another owner. In a
 * bubble everyone nearby reads them, so they name no repository at all: the Brick goes on with the one it was just refused.
 */
export function cardWords(
    said: {
        saidInNow: (args: { bot: string; repo: string }) => string;
        saidOwnCopy: (args: { bot: string; repo: string }) => string;
        saidInNowNearby: (args: { bot: string }) => string;
        saidOwnCopyNearby: (args: { bot: string }) => string;
    },
    access: Pick<BotGitHubAccess, "botName" | "repo">,
    why: "in" | "own_copy",
    nearby: boolean
): string {
    const bot = access.botName;
    if (nearby) return why === "in" ? said.saidInNowNearby({ bot }) : said.saidOwnCopyNearby({ bot });
    return why === "in" ? said.saidInNow({ bot, repo: access.repo }) : said.saidOwnCopy({ bot, repo: access.repo });
}

/** Why a key was not saved, as Orbit's `code` says it; anything else is a plain failure. */
export type RepoKeyProblem =
    | "refused"
    | "not_this_repo"
    | "read_only"
    | "not_one_repo_key"
    | "too_many"
    | "moved"
    | "failed";

const PROBLEMS: readonly string[] = ["refused", "not_this_repo", "read_only", "not_one_repo_key", "too_many", "moved"];

export function repoKeyProblem(error: unknown): RepoKeyProblem {
    const code = (error as { code?: unknown } | undefined)?.code;
    return typeof code === "string" && PROBLEMS.includes(code) ? (code as RepoKeyProblem) : "failed";
}

/**
 * How often the card asks Orbit where the repository stands: every ask, whatever started it (the card opening, the person coming
 * back to the tab, a new message, the watch after a tap), keeps `minGap` from the last one, and after Orbit says "too many" (429)
 * nothing is asked for a minute. That keeps the card well under Orbit's 30 looks a minute, however often the person switches tabs.
 */
export const ACCESS_BACKOFF_MS = 60_000;

export class AccessPacer {
    private lastAt = Number.NEGATIVE_INFINITY;
    private pausedUntil = 0;

    /** Whether an ask may go out now, at least `minGap` after the last one and not while paused. Counts it when it may. */
    take(now: number, minGap: number): boolean {
        if (now < this.pausedUntil || now - this.lastAt < minGap) return false;
        this.lastAt = now;
        return true;
    }

    /** An ask failed: a "too many" from Orbit pauses asking for a minute. */
    failed(error: unknown, now: number): void {
        if ((error as { status?: unknown } | undefined)?.status === 429) this.pausedUntil = now + ACCESS_BACKOFF_MS;
    }

    /** How long until an ask with this gap may go out (0: now). */
    wait(now: number, minGap: number): number {
        return Math.max(0, this.pausedUntil - now, this.lastAt + minGap - now);
    }
}

type TimerHandle = ReturnType<typeof setTimeout>;

/**
 * The card's checks, paced: one that comes too soon after the last (the person back from GitHub within a few seconds) is not dropped
 * but runs once the gap is up, on a single timer, so the card never waits for some later trigger to notice the change.
 */
export class PacedChecks {
    readonly pacer = new AccessPacer();
    private later: TimerHandle | undefined;
    private stopped = false;

    constructor(
        private readonly run: () => void,
        private readonly timers: {
            set: (go: () => void, ms: number) => TimerHandle;
            clear: (handle: TimerHandle) => void;
        } = {
            set: (go, ms) => setTimeout(go, ms),
            clear: (handle) => clearTimeout(handle),
        }
    ) {}

    /** Runs a check now when the gap allows, otherwise once when it is up (one waiting check at most). */
    ask(now: number, minGap: number): void {
        if (this.stopped) return;
        if (this.pacer.take(now, minGap)) {
            this.run();
            return;
        }
        if (this.later) return;
        this.later = this.timers.set(() => {
            this.later = undefined;
            this.ask(Date.now(), minGap);
        }, this.pacer.wait(now, minGap));
    }

    /** The card closed: nothing waits any more. */
    stop(): void {
        this.stopped = true;
        if (this.later) this.timers.clear(this.later);
        this.later = undefined;
    }
}

/**
 * Where a card's person got to, by message, for as long as the page is open: a card that gives the dock to a newer one and comes
 * back later picks up where it was (it went to GitHub from the card, the words to the Brick went or are on their way) instead of
 * starting over and closing without telling its Brick to carry on. Nothing secret: no key, no address.
 */
export interface GitHubCardProgress {
    /** It was not open when the card was first shown: only then does "it's in now" mean anything */
    needed: boolean;
    /** The person went to GitHub, saved or removed a key from the card */
    tapped: boolean;
    /** A key was saved from the card */
    saved: boolean;
    /** The key the card first saw refused (or unreadable) */
    refusedKeyId: string | undefined;
    /** The words to the Brick are on the chat server */
    told: boolean;
    /** The words to the Brick, while they are on their way (or wait on the chat's own Retry) */
    sending: Promise<void> | undefined;
    /** The first send failed: they wait on the chat's Retry (sending) or were dropped (not sending) */
    sendFailed: boolean;
    /** The card on screen for this message, told after each step of the send */
    onChange: (() => void) | undefined;
}

const cardProgress = new Map<string, GitHubCardProgress>();

/** The progress kept for this card's message (a new one when it has none, or no message id). */
export function gitHubCardProgress(messageId: string | undefined): GitHubCardProgress {
    const fresh: GitHubCardProgress = {
        needed: false,
        tapped: false,
        saved: false,
        refusedKeyId: undefined,
        told: false,
        sending: undefined,
        sendFailed: false,
        onChange: undefined,
    };
    if (!messageId) return fresh;
    const kept = cardProgress.get(messageId);
    if (kept) return kept;
    cardProgress.set(messageId, fresh);
    return fresh;
}

/**
 * Tells the Brick to carry on, once: the words go through `say`, which answers when the chat server has them (and calls back when
 * they wait on the chat's own Retry). A second call while they are on their way, or after they went, sends nothing. When they were
 * dropped the next call may send them again. The card on screen (`onChange`) is told after each step.
 */
export function sayOnce(
    progress: GitHubCardProgress,
    say: (onNotSent: () => void) => Promise<void> | void
): Promise<void> {
    const changed = () => progress.onChange?.();
    if (progress.told) return Promise.resolve();
    if (progress.sending) return progress.sending;
    progress.sendFailed = false;
    const sending = (async () => {
        try {
            await say(() => {
                progress.sendFailed = true;
                changed();
            });
            progress.told = true;
            progress.sendFailed = false;
        } catch {
            progress.sendFailed = true;
        } finally {
            progress.sending = undefined;
            changed();
        }
    })();
    progress.sending = sending;
    changed();
    return sending;
}

/** Cards a person closed with the X, by message, for as long as the page is open. */
const closedGitHubAccess = new Set<string>();

export function closeGitHubAccess(messageId: string): void {
    closedGitHubAccess.add(messageId);
}

export function isGitHubAccessClosed(messageId: string): boolean {
    return closedGitHubAccess.has(messageId);
}
