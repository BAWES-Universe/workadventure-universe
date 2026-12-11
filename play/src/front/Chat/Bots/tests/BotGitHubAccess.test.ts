import { describe, expect, it, vi } from "vitest";
import {
    ACCESS_BACKOFF_MS,
    AccessPacer,
    PacedChecks,
    BOT_GITHUB_ACCESS_KEY,
    cardWords,
    closeGitHubAccess,
    gitHubCardProgress,
    gitHubCardView,
    isGitHubAccessClosed,
    offersKey,
    offersOwnCopy,
    refusedKeyOf,
    sayOnce,
    parseBotGitHubAccess,
    parseNearbyGitHubAccess,
    readBotGitHubAccess,
    repoKeyProblem,
    repoName,
} from "../BotGitHubAccess";
import { parseGitHubAccess, type GitHubAccessLook } from "../../Bricks/Apps/GitHub";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const CARD = {
    repo: "BAWES-Universe/universe-ux",
    account: "BAWES-Universe",
    accountType: "Organization",
    case: "not_let_in",
    yours: false,
    partly: true,
};
const look = (state: GitHubAccessLook["state"]): GitHubAccessLook => ({
    state,
    repo: CARD.repo,
    account: CARD.account,
    accountType: "Organization",
    yours: false,
    partly: true,
    letInUrl: "https://github.com/apps/bawes-universe/installations/new/permissions?target_id=1",
    keyPageUrl: "https://github.com/settings/personal-access-tokens/new?name=x",
    shareUrl: "https://github.com/apps/bawes-universe/installations/new/permissions?target_id=1",
    hasKey: state === "key",
    keyId: state === "key" ? "a".repeat(24) : undefined,
});

describe("the GitHub card a bot sends", () => {
    it("reads a card and keeps only its own fields", () => {
        expect(parseBotGitHubAccess({ ...CARD, extra: "x" }, BOT, " Nora ")).toEqual({
            botId: BOT,
            botName: "Nora",
            ...CARD,
        });
    });

    it("refuses a card whose account is not the repository's owner, a bad name or a made-up case", () => {
        expect(parseBotGitHubAccess({ ...CARD, account: "evil" }, BOT, "Nora")).toBeUndefined();
        expect(parseBotGitHubAccess({ ...CARD, repo: "a/b/c" }, BOT, "Nora")).toBeUndefined();
        expect(parseBotGitHubAccess({ ...CARD, repo: "javascript:alert(1)" }, BOT, "Nora")).toBeUndefined();
        expect(parseBotGitHubAccess({ ...CARD, case: "merge" }, BOT, "Nora")).toBeUndefined();
        expect(parseBotGitHubAccess(CARD, "", "Nora")).toBeUndefined();
        expect(parseBotGitHubAccess([CARD], BOT, "Nora")).toBeUndefined();
    });

    it("reads it from a bubble's private event and from a bot's notice only", () => {
        expect(parseNearbyGitHubAccess(JSON.stringify(CARD), BOT, "Nora")?.repo).toBe(CARD.repo);
        expect(parseNearbyGitHubAccess("not json", BOT, "Nora")).toBeUndefined();
        const content = { msgtype: "m.notice", body: "words", [BOT_GITHUB_ACCESS_KEY]: CARD };
        expect(readBotGitHubAccess(`@bot_${BOT}:matrix.example`, content, "Nora")?.case).toBe("not_let_in");
        expect(readBotGitHubAccess("@sam:matrix.example", content, "Nora")).toBeUndefined();
        expect(
            readBotGitHubAccess(`@bot_${BOT}:matrix.example`, { ...content, msgtype: "m.text" }, "Nora")
        ).toBeUndefined();
    });

    it("names the repository by its own name", () => {
        expect(repoName("BAWES-Universe/universe-ux")).toBe("universe-ux");
    });

    it("remembers a closed card for as long as the page is open", () => {
        expect(isGitHubAccessClosed("m1")).toBe(false);
        closeGitHubAccess("m1");
        expect(isGitHubAccessClosed("m1")).toBe(true);
    });
});

describe("what the card shows", () => {
    const fresh = { needed: false, saved: false };
    const needed = { needed: true, saved: false };

    it("offers nothing until Orbit answered", () => {
        expect(gitHubCardView({ case: "not_let_in" }, undefined, fresh)).toBe("checking");
    });

    it("closes a card that is done already when it is first shown", () => {
        expect(gitHubCardView({ case: "not_let_in" }, look("in"), fresh)).toBe("gone");
        expect(gitHubCardView({ case: "not_let_in" }, look("key"), fresh)).toBe("gone");
    });

    it("says it's in once it opened while the card was shown, or a key was saved from it", () => {
        expect(gitHubCardView({ case: "not_let_in" }, look("in"), needed)).toBe("in");
        expect(gitHubCardView({ case: "key_refused" }, look("key"), { needed: true, saved: true })).toBe("in");
    });

    it("shows a card back in the dock after a key was saved from it as in, before any look (none is asked once saved)", () => {
        expect(gitHubCardView({ case: "key_refused" }, undefined, { needed: true, saved: true })).toBe("in");
        expect(gitHubCardView({ case: "not_let_in" }, null, { needed: true, saved: true })).toBe("in");
    });

    it("keeps a refused key's card while that key is still saved", () => {
        expect(gitHubCardView({ case: "key_refused" }, look("key"), fresh)).toBe("key_refused");
        expect(gitHubCardView({ case: "key_refused" }, look("key"), needed)).toBe("key_refused");
    });

    it("never says it's in while a key Universe can't read is saved: the next try runs with that key", () => {
        for (const kind of ["not_let_in", "read_only", "key_refused"] as const) {
            expect(gitHubCardView({ case: kind }, look("key_unreadable"), needed)).toBe("key_refused");
        }
        expect(parseGitHubAccess(look("key_unreadable"), CARD.repo)?.state).toBe("key_unreadable");
    });

    it("says it's in once another key replaced the refused one (another tab, the Apps page)", () => {
        const refused = { ...needed, refusedKeyId: "a".repeat(24) };
        expect(gitHubCardView({ case: "key_refused" }, look("key"), refused)).toBe("key_refused");
        expect(gitHubCardView({ case: "key_refused" }, { ...look("key"), keyId: "b".repeat(24) }, refused)).toBe("in");
        // Orbit names no key: nothing can be told apart, so the refused card stays
        expect(gitHubCardView({ case: "key_refused" }, { ...look("key"), keyId: undefined }, refused)).toBe(
            "key_refused"
        );
    });

    it("says it's in once the refused key is removed and the sign-in can work there", () => {
        expect(gitHubCardView({ case: "key_refused" }, look("in"), needed)).toBe("in");
        expect(gitHubCardView({ case: "key_refused" }, look("not_let_in"), needed)).toBe("offer");
    });

    it("follows Orbit: waiting, read only, not let in", () => {
        expect(gitHubCardView({ case: "not_let_in" }, look("waiting"), fresh)).toBe("waiting");
        expect(gitHubCardView({ case: "not_let_in" }, look("read_only"), fresh)).toBe("read_only");
        expect(gitHubCardView({ case: "read_only" }, look("not_let_in"), fresh)).toBe("offer");
    });

    it("falls back on the bot's card when GitHub or Orbit can't be asked", () => {
        expect(gitHubCardView({ case: "read_only" }, null, fresh)).toBe("read_only");
        expect(gitHubCardView({ case: "not_let_in" }, null, fresh)).toBe("unknown");
        expect(gitHubCardView({ case: "not_let_in" }, look("unknown"), fresh)).toBe("unknown");
        expect(gitHubCardView({ case: "key_refused" }, look("unknown"), fresh)).toBe("key_refused");
    });

    it("reads why a key was not saved", () => {
        expect(repoKeyProblem({ code: "not_this_repo" })).toBe("not_this_repo");
        expect(repoKeyProblem({ code: "refused" })).toBe("refused");
        expect(repoKeyProblem({ code: "read_only" })).toBe("read_only");
        expect(repoKeyProblem({ code: "not_one_repo_key" })).toBe("not_one_repo_key");
        expect(repoKeyProblem({ code: "too_many" })).toBe("too_many");
        expect(repoKeyProblem({ code: "moved" })).toBe("moved");
        expect(repoKeyProblem({ code: "too_many_tries" })).toBe("failed");
        expect(repoKeyProblem(new Error("network"))).toBe("failed");
        expect(repoKeyProblem(undefined)).toBe("failed");
    });
});

describe("Orbit's answer about one repository", () => {
    it("keeps only GitHub's own pages", () => {
        const parsed = parseGitHubAccess(
            { ...look("not_let_in"), letInUrl: "https://evil.example/x", keyPageUrl: "http://github.com/x" },
            CARD.repo
        );
        expect(parsed?.letInUrl).toBeUndefined();
        expect(parsed?.keyPageUrl).toBeUndefined();
        expect(parsed?.shareUrl).toMatch(/^https:\/\/github\.com\//);
    });

    it("keeps the saved key's id only when it is one", () => {
        expect(parseGitHubAccess(look("key"), CARD.repo)?.keyId).toBe("a".repeat(24));
        expect(parseGitHubAccess({ ...look("key"), keyId: "github_pat_x" }, CARD.repo)?.keyId).toBeUndefined();
    });

    it("refuses an answer about another repository or a made-up state", () => {
        expect(parseGitHubAccess(look("in"), "BAWES-Universe/other")).toBeUndefined();
        expect(parseGitHubAccess({ ...look("in"), state: "admin" }, CARD.repo)).toBeUndefined();
        expect(parseGitHubAccess({ ...look("in"), account: "evil" }, CARD.repo)).toBeUndefined();
        expect(parseGitHubAccess(look("in"), "bawes-universe/UNIVERSE-UX")?.state).toBe("in");
    });
});

describe("what the card sends the Brick", () => {
    const said = {
        saidInNow: ({ bot, repo }: { bot: string; repo: string }) => `${bot}, ${repo} is in now. Please carry on.`,
        saidOwnCopy: ({ bot, repo }: { bot: string; repo: string }) =>
            `${bot}, please put the changes in my own copy of ${repo}.`,
        saidInNowNearby: ({ bot }: { bot: string }) => `${bot}, it's in now. Please carry on.`,
        saidOwnCopyNearby: ({ bot }: { bot: string }) => `${bot}, please put the changes in my own copy.`,
    };
    const access = { botName: "Nora", repo: "BAWES-Universe/universe-ux" };

    it("names the repository in full in a direct message, so a same-named one elsewhere is never meant", () => {
        expect(cardWords(said, access, "in", false)).toBe(
            "Nora, BAWES-Universe/universe-ux is in now. Please carry on."
        );
        expect(cardWords(said, access, "own_copy", false)).toBe(
            "Nora, please put the changes in my own copy of BAWES-Universe/universe-ux."
        );
    });

    it("names no repository in a bubble, where everyone nearby reads it", () => {
        for (const why of ["in", "own_copy"] as const) {
            const words = cardWords(said, access, why, true);
            expect(words).not.toMatch(/universe-ux|BAWES-Universe/i);
            expect(words.startsWith("Nora, ")).toBe(true);
        }
    });
});

describe("how often the card asks Orbit", () => {
    it("keeps every ask apart, whatever starts it", () => {
        const pacer = new AccessPacer();
        expect(pacer.take(0, 0)).toBe(true);
        expect(pacer.take(1000, 5000)).toBe(false);
        expect(pacer.take(4999, 5000)).toBe(false);
        expect(pacer.take(5000, 5000)).toBe(true);
    });

    it("asks nothing for a minute after Orbit says too many, then goes on", () => {
        const pacer = new AccessPacer();
        expect(pacer.take(0, 0)).toBe(true);
        pacer.failed({ status: 429 }, 100);
        for (const at of [5_000, 30_000, 60_099]) expect(pacer.take(at, 5000)).toBe(false);
        expect(pacer.take(100 + ACCESS_BACKOFF_MS, 5000)).toBe(true);
    });

    it("does not pause on other failures", () => {
        const pacer = new AccessPacer();
        expect(pacer.take(0, 0)).toBe(true);
        pacer.failed({ status: 502 }, 0);
        pacer.failed(new Error("offline"), 0);
        expect(pacer.take(5000, 5000)).toBe(true);
    });

    it("stays under 30 asks a minute however often the tab is switched", () => {
        const pacer = new AccessPacer();
        let asked = 0;
        for (let at = 0; at < 60_000; at += 250) if (pacer.take(at, 4500)) asked += 1;
        expect(asked).toBeLessThanOrEqual(14);
    });
});

describe("a check that comes too soon", () => {
    it("runs once the gap is up instead of being dropped, on one timer, and not after the card closed", () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(0);
            const run = vi.fn();
            const checks = new PacedChecks(run);
            checks.ask(Date.now(), 0);
            expect(run).toHaveBeenCalledTimes(1);
            // Back from GitHub two seconds later: too soon, so it waits for the gap instead of being lost
            vi.setSystemTime(2000);
            checks.ask(Date.now(), 5000);
            checks.ask(Date.now(), 5000);
            expect(run).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(2999);
            expect(run).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1);
            expect(run).toHaveBeenCalledTimes(2);
            // Closed while one waits: it never runs
            checks.ask(Date.now(), 5000);
            checks.stop();
            vi.advanceTimersByTime(10_000);
            expect(run).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("waits out a 429 pause before the next check", () => {
        const pacer = new AccessPacer();
        pacer.take(0, 0);
        pacer.failed({ status: 429 }, 0);
        expect(pacer.wait(1000, 5000)).toBe(ACCESS_BACKOFF_MS - 1000);
        expect(pacer.wait(ACCESS_BACKOFF_MS, 5000)).toBe(0);
    });
});

describe("the refused key a card holds", () => {
    const refused = { case: "key_refused" as const };
    const withKey = (state: "key" | "key_unreadable", keyId: string): GitHubAccessLook => ({ ...look(state), keyId });

    it("takes the first key Orbit names, readable or not, and keeps it", () => {
        expect(refusedKeyOf(refused, withKey("key_unreadable", "A"), undefined)).toBe("A");
        expect(refusedKeyOf(refused, withKey("key", "B"), "A")).toBe("A");
        expect(refusedKeyOf(refused, withKey("key", "A"), undefined)).toBe("A");
        expect(refusedKeyOf({ case: "not_let_in" }, withKey("key", "A"), undefined)).toBeUndefined();
        expect(refusedKeyOf(refused, look("in"), undefined)).toBeUndefined();
        expect(refusedKeyOf(refused, undefined, undefined)).toBeUndefined();
    });

    it("an unreadable key A then a key B saved in another tab: the card shows B as the way in", () => {
        const card = { case: "key_refused" as const };
        let refusedKeyId = refusedKeyOf(card, withKey("key_unreadable", "A"), undefined);
        expect(gitHubCardView(card, withKey("key_unreadable", "A"), { needed: true, saved: false, refusedKeyId })).toBe(
            "key_refused"
        );
        refusedKeyId = refusedKeyOf(card, withKey("key", "B"), refusedKeyId);
        expect(gitHubCardView(card, withKey("key", "B"), { needed: true, saved: false, refusedKeyId })).toBe("in");
    });
});

describe("the own-copy offer", () => {
    it("is never made for a repository in the person's own account", () => {
        expect(offersOwnCopy({ yours: true }, undefined)).toBe(false);
        expect(offersOwnCopy({ yours: false }, undefined)).toBe(true);
        expect(offersOwnCopy({ yours: false }, { ...look("read_only"), yours: true })).toBe(false);
        expect(offersOwnCopy({ yours: true }, { ...look("read_only"), yours: false })).toBe(true);
    });
});

describe("telling the Brick to carry on", () => {
    it("is told only once the chat server has the words, and never sent twice", async () => {
        const progress = gitHubCardProgress(undefined);
        let deliver: () => void = () => {};
        const say = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    deliver = resolve;
                })
        );
        const first = sayOnce(progress, say);
        const second = sayOnce(progress, say);
        expect(say).toHaveBeenCalledTimes(1);
        expect(progress.told).toBe(false);
        expect(progress.sending).toBeDefined();
        deliver();
        await Promise.all([first, second]);
        expect(progress.told).toBe(true);
        expect(progress.sending).toBeUndefined();
        await sayOnce(progress, say);
        expect(say).toHaveBeenCalledTimes(1);
    });

    it("shows the words waiting on the chat's own Retry, then told once that retry sends them", async () => {
        const progress = gitHubCardProgress(undefined);
        const seen: string[] = [];
        progress.onChange = () => seen.push(`${progress.told}/${!!progress.sending}/${progress.sendFailed}`);
        let retried: () => void = () => {};
        const sending = sayOnce(
            progress,
            (onNotSent) =>
                new Promise<void>((resolve) => {
                    onNotSent();
                    retried = resolve;
                })
        );
        expect(progress.sendFailed).toBe(true);
        expect(progress.told).toBe(false);
        // A second tap while the words wait on the chat's Retry sends nothing
        const again = vi.fn();
        void sayOnce(progress, again);
        expect(again).not.toHaveBeenCalled();
        retried();
        await sending;
        expect(progress.told).toBe(true);
        expect(progress.sendFailed).toBe(false);
        expect(seen).toContain("false/true/true");
        expect(seen[seen.length - 1]).toBe("true/false/false");
    });

    it("words that were dropped are not told, and the person's next tap sends them again", async () => {
        const progress = gitHubCardProgress(undefined);
        await sayOnce(progress, () => Promise.reject(new Error("dropped")));
        expect(progress.told).toBe(false);
        expect(progress.sendFailed).toBe(true);
        expect(progress.sending).toBeUndefined();
        await sayOnce(progress, () => Promise.resolve());
        expect(progress.told).toBe(true);
    });

    it("a bubble's send has no answer: it counts as told", async () => {
        const progress = gitHubCardProgress(undefined);
        await sayOnce(progress, () => undefined);
        expect(progress.told).toBe(true);
    });
});

describe("a card that gives the dock away", () => {
    it("keeps where its person got to by message, so it comes back tapped and tells its Brick", async () => {
        const first = gitHubCardProgress("$card-a");
        first.needed = true;
        first.tapped = true;
        first.refusedKeyId = "A";
        // Another bot's card takes the dock; card A comes back later
        const back = gitHubCardProgress("$card-a");
        expect(back).toBe(first);
        expect(back.tapped).toBe(true);
        expect(back.needed).toBe(true);
        expect(back.refusedKeyId).toBe("A");
        // Needed and tapped: its first "in" is "in", not "gone", so it tells its Brick
        expect(gitHubCardView(CARD_CASE, look("in"), { needed: back.needed, saved: back.saved })).toBe("in");
        await sayOnce(back, () => Promise.resolve());
        expect(gitHubCardProgress("$card-a").told).toBe(true);
    });

    it("a card that was already open before anyone tapped still closes by itself", () => {
        const fresh = gitHubCardProgress("$card-b");
        expect(gitHubCardView(CARD_CASE, look("in"), { needed: fresh.needed, saved: fresh.saved })).toBe("gone");
    });

    it("a card with no message id keeps nothing", () => {
        const one = gitHubCardProgress(undefined);
        one.tapped = true;
        expect(gitHubCardProgress(undefined).tapped).toBe(false);
    });
});

const CARD_CASE = { case: "not_let_in" as const };

describe("the key offer", () => {
    it("is made where a key can be the way in: the sign-in refused, the saved key refused, or GitHub not asked", () => {
        expect(offersKey({}, look("not_let_in"), "offer")).toBe(true);
        expect(offersKey({}, look("key"), "key_refused")).toBe(true);
        expect(offersKey({}, look("unknown"), "unknown")).toBe(true);
    });

    it("is not made while waiting, read-only, checking or once it is in, or with no key page from Orbit", () => {
        expect(offersKey({}, look("waiting"), "waiting")).toBe(false);
        expect(offersKey({}, look("read_only"), "read_only")).toBe(false);
        expect(offersKey({}, undefined, "checking")).toBe(false);
        expect(offersKey({}, look("in"), "in")).toBe(false);
        expect(offersKey({}, { ...look("not_let_in"), keyPageUrl: undefined }, "offer")).toBe(false);
    });

    it("is never made for a refused Make my own copy: it runs on the sign-in only, so a key for one repository does not help", () => {
        const card = parseBotGitHubAccess({ ...CARD, forFork: true }, BOT, "Nora")!;
        expect(card.forFork).toBe(true);
        expect(offersKey(card, look("not_let_in"), "offer")).toBe(false);
        expect(offersKey(card, look("unknown"), "unknown")).toBe(false);
        // The same refusal on another tool still offers it
        const plain = parseBotGitHubAccess(CARD, BOT, "Nora")!;
        expect(plain.forFork).toBeUndefined();
        expect(offersKey(plain, look("not_let_in"), "offer")).toBe(true);
    });

    it("is said only by a real true, nothing else", () => {
        expect(parseBotGitHubAccess({ ...CARD, forFork: "yes" }, BOT, "Nora")!.forFork).toBeUndefined();
        expect(parseNearbyGitHubAccess(JSON.stringify({ ...CARD, forFork: true }), BOT, "Nora")!.forFork).toBe(true);
    });
});
