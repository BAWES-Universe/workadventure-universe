import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";

// The tests resolve Svelte's server build, where onMount does nothing; the card asks Orbit from onMount, so it gets the browser's
vi.mock("svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const internal = await import("svelte/internal");
    return {
        ...actual,
        onMount: (run: () => unknown) => {
            internal.get_current_component().$$.on_mount.push(run);
        },
    };
});

// Every string of the card reads back as its own name and its arguments, so the test says which line the card chose
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const githubAccess = new Proxy(
        {},
        {
            get: (_target, key: string) => (args?: Record<string, string>) =>
                `${key}${args ? `(${Object.values(args).join(",")})` : ""}`,
        }
    );
    return { default: readable({ chat: { githubAccess } }), locale: readable("en-US") };
});

const getGitHubAccess = vi.fn();
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getGitHubAccess: (...args: unknown[]) => getGitHubAccess(...args),
        saveGitHubRepoKey: vi.fn(),
        dropGitHubRepoKey: vi.fn(),
    },
}));

import type { BotGitHubAccess } from "../../../Bots/BotGitHubAccess";
import BotGitHubAccessCard from "../BotGitHubAccessCard.svelte";

const ACCESS: BotGitHubAccess = {
    botId: "b-1",
    botName: "Nora",
    repo: "BAWES-Universe/universe-ux",
    account: "BAWES-Universe",
    accountType: "Organization",
    case: "not_let_in",
    yours: false,
    partly: false,
};
const orbitSays = (state: string, over: Record<string, unknown> = {}) => ({
    state,
    repo: ACCESS.repo,
    account: ACCESS.account,
    accountType: "Organization",
    yours: false,
    partly: false,
    letInUrl: "https://github.com/apps/bawes-universe/installations/new/permissions?target_id=1",
    keyPageUrl: "https://github.com/settings/personal-access-tokens/new?name=x",
    shareUrl: undefined,
    hasKey: state === "key" || state === "key_unreadable",
    keyId: state === "key" || state === "key_unreadable" ? "a".repeat(24) : undefined,
    ...over,
});

describe("the GitHub permission card's key offer", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.clearAllMocks();
    });

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(access: BotGitHubAccess, answer: unknown) {
        getGitHubAccess.mockResolvedValue(answer);
        shown = new BotGitHubAccessCard({ target, props: { access } });
        await tick();
        await vi.waitFor(() => expect(getGitHubAccess).toHaveBeenCalled());
        await Promise.resolve();
        await tick();
    }
    const text = () => (target.textContent ?? "").replace(/\s+/g, " ").trim();
    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid=${id}]`);

    it("offers a key for just this repository when Universe isn't let in", async () => {
        await show(ACCESS, orbitSays("not_let_in"));
        expect(byId("botGitHubAccessLetIn")).not.toBeNull();
        expect(byId("botGitHubAccessUseKey")).not.toBeNull();
    });

    it("offers none for a refused Make my own copy, which runs on the sign-in only", async () => {
        await show({ ...ACCESS, forFork: true }, orbitSays("not_let_in"));
        expect(byId("botGitHubAccessLetIn")).not.toBeNull();
        expect(byId("botGitHubAccessUseKey")).toBeNull();
    });

    it("says copying uses the sign-in, not 'make a new key', when a key Universe can't read is saved for the original", async () => {
        await show({ ...ACCESS, forFork: true }, orbitSays("key_unreadable"));
        expect(byId("botGitHubAccessTitle")?.textContent).toBe("titleForkSignIn(universe-ux)");
        expect(text()).toContain("lineForkSignIn(universe-ux)");
        expect(text()).not.toContain("lineKeyUnreadable");
        expect(byId("botGitHubAccessUseKey")).toBeNull();
    });

    it("still says to make a new key for another tool's refused key", async () => {
        await show({ ...ACCESS, case: "key_refused" }, orbitSays("key_unreadable"));
        expect(byId("botGitHubAccessTitle")?.textContent).toBe("titleKeyRefused(universe-ux)");
        expect(text()).toContain("lineKeyUnreadable(universe-ux)");
        expect(byId("botGitHubAccessUseKey")).not.toBeNull();
    });
});
