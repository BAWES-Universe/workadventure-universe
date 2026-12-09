<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { BotGitHubAccess, RepoKeyProblem } from "../../Bots/BotGitHubAccess";
    import { PacedChecks, cardWords, gitHubCardView, repoKeyProblem, repoName } from "../../Bots/BotGitHubAccess";
    import { cleanKey, parseGitHubAccess, type GitHubAccessLook } from "../../Bricks/Apps/GitHub";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import {
        IconBrandGithub,
        IconCheck,
        IconCopy,
        IconExternalLink,
        IconEye,
        IconGitFork,
        IconKey,
        IconLock,
        IconTrash,
        IconX,
    } from "@wa-icons";

    /**
     * The card a Brick shows its owner when GitHub said no to it (permission card, mock approved by Khalid 7 Dec 2026). Pinned
     * above the message box like the Reconnect card. It names what is wrong in plain words and gives one way through: let
     * Universe in (GitHub's own page, which sends a request to the owners when the person is not one), a key for just this
     * repository, or the person's own copy. Orbit is asked where the repository stands before anything works, again when the
     * person comes back to this tab, and while they are on GitHub; once it is in, the Brick is told to carry on.
     */
    export let access: BotGitHubAccess;
    /** X or Not now: hides the card for this person. */
    export let onClose: () => void = () => {};
    /** Sends plain words to the Brick, in the person's name, in this chat. */
    export let onSay: (words: string) => void = () => {};
    /** Shown in a bubble: what the card sends there is read by everyone nearby, so it names no repository. */
    export let nearby = false;
    /** Changes when the chat moves on (a new message): the card asks Orbit again. */
    export let refresh: unknown = undefined;

    /** The least time between two asks, whatever starts them (a new message, coming back to the tab, the watch) */
    const RECHECK_EVERY_MS = 5000;
    /** While the person is on GitHub after a tap: asked this often, for this long */
    const WATCH_EVERY_MS = 5000;
    const WATCH_FOR_MS = 10 * 60 * 1000;

    $: text = $LL.chat.githubAccess;
    $: name = repoName(access.repo);
    $: bot = access.botName;

    let look: GitHubAccessLook | null | undefined = undefined;
    // Whether it was not open when the card was first shown: only then does "it's in now" mean anything
    let needed = false;
    let saved = false;
    // The person went to GitHub from the card (or saved a key): once it is in, the Brick is told without another tap
    let tapped = false;
    let told = false;
    let keyOpen = false;
    let key = "";
    let busy = false;
    let problem: RepoKeyProblem | undefined;
    let copied = false;
    let removing = false;
    let removeFailed = false;
    // The key this card's Remove took: its button stays hidden while Orbit still names that key (the next look shows it gone)
    let removedKeyId: string | undefined;
    // The saved key the card first saw refused: another key saved since (another tab, the Apps page) is a new way in
    let refusedKeyId: string | undefined;

    $: view = gitHubCardView(access, look, { needed, saved, refusedKeyId });
    $: if (view === "gone") onClose();
    $: if (view === "in" && tapped && !told) carryOn();

    let destroyed = false;
    let asking = false;
    // Every check keeps its gap from the last; one that comes too soon runs once the gap is up
    const checks = new PacedChecks(() => void askOrbit());
    let watchTimer: ReturnType<typeof setInterval> | undefined;
    let watchUntil = 0;

    function recheck(minGap = RECHECK_EVERY_MS): void {
        if (asking || saved) return;
        checks.ask(Date.now(), minGap);
    }

    async function askOrbit(): Promise<void> {
        if (asking || saved || destroyed) return;
        /* eslint-disable require-atomic-updates */
        asking = true;
        try {
            const answer = await botApiService.getGitHubAccess(access.repo).catch((error: unknown) => {
                // A "too many" from Orbit pauses asking for a minute
                checks.pacer.failed(error, Date.now());
                return null;
            });
            if (destroyed) return;
            // A look that fails after one worked (Orbit busy, too many looks) keeps what was shown: the card does not flip to "can't tell"
            const next = answer === null ? null : parseGitHubAccess(answer, access.repo) ?? null;
            if (next !== null || look === undefined || look === null) look = next;
            if (refusedKeyId === undefined && access.case === "key_refused" && look?.state === "key")
                refusedKeyId = look.keyId;
            // The first answer that still needs something makes a later "it's in" worth saying
            const now = gitHubCardView(access, look, { needed, saved, refusedKeyId });
            if (now !== "checking" && now !== "gone") needed = true;
        } finally {
            asking = false;
            /* eslint-enable require-atomic-updates */
        }
    }

    function watch(): void {
        watchUntil = Date.now() + WATCH_FOR_MS;
        if (watchTimer) return;
        watchTimer = setInterval(() => {
            if (Date.now() > watchUntil || view === "in") {
                clearInterval(watchTimer);
                watchTimer = undefined;
                return;
            }
            // The timer's own beat may land a little early: a small slack keeps it from skipping every other beat
            recheck(WATCH_EVERY_MS - 500);
        }, WATCH_EVERY_MS);
    }

    function onFocus(): void {
        if (document.visibilityState === "visible") recheck();
    }

    onMount(() => {
        recheck(0);
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onFocus);
    });
    onDestroy(() => {
        destroyed = true;
        window.removeEventListener("focus", onFocus);
        document.removeEventListener("visibilitychange", onFocus);
        if (watchTimer) clearInterval(watchTimer);
        checks.stop();
    });

    let lastRefresh = refresh;
    $: if (refresh !== lastRefresh) {
        lastRefresh = refresh;
        if (look !== undefined) recheck();
    }

    function wentToGitHub(): void {
        tapped = true;
        watch();
    }

    function carryOn(): void {
        if (told) return;
        told = true;
        onSay(cardWords(text, access, "in", nearby));
    }

    function ownCopy(): void {
        onSay(cardWords(text, access, "own_copy", nearby));
        onClose();
    }

    async function copyLink(): Promise<void> {
        if (!look?.shareUrl) return;
        try {
            await navigator.clipboard.writeText(look.shareUrl);
            copied = true;
        } catch {
            copied = false;
        }
    }

    async function saveKey(): Promise<void> {
        const clean = cleanKey(key);
        if (!clean || busy) return;
        busy = true;
        problem = undefined;
        try {
            await botApiService.saveGitHubRepoKey(access.repo, clean);
            if (destroyed) return;
            /* eslint-disable require-atomic-updates */
            key = "";
            keyOpen = false;
            saved = true;
            tapped = true;
        } catch (error) {
            problem = repoKeyProblem(error);
        } finally {
            busy = false;
            /* eslint-enable require-atomic-updates */
        }
    }

    /**
     * A key GitHub said no to (or one Universe can't read) is what a Brick's next try runs with, so letting Universe in does not help
     * until it is gone: Remove forgets it, and the card asks Orbit again where the sign-in stands. The person's own tap, so once it is
     * in the Brick is told to carry on.
     */
    async function removeKey(): Promise<void> {
        if (removing || !look?.hasKey) return;
        const keyId = look.keyId;
        removing = true;
        removeFailed = false;
        try {
            // Only the key this card showed: a newer one saved since (another tab) is kept, and the card looks again
            await botApiService.dropGitHubRepoKey(access.repo, keyId);
            if (destroyed) return;
            /* eslint-disable require-atomic-updates */
            removedKeyId = keyId ?? "";
            keyOpen = false;
            tapped = true;
            watch();
            recheck(0);
        } catch (error) {
            if ((error as { code?: unknown } | undefined)?.code === "key_changed") recheck(0);
            else removeFailed = true;
        } finally {
            removing = false;
            /* eslint-enable require-atomic-updates */
        }
    }

    function problemWords(which: RepoKeyProblem): string {
        if (which === "refused") return text.keyRefused();
        if (which === "not_this_repo") return text.keyNotThisRepo({ name });
        if (which === "read_only") return text.keyReadOnly({ name });
        if (which === "not_one_repo_key") return text.keyNotOneRepo({ name });
        if (which === "too_many") return text.keyTooMany();
        if (which === "moved") return text.keyMoved({ name, bot });
        return text.keyFailed();
    }

    $: canKey = !!look?.keyPageUrl && (view === "offer" || view === "key_refused" || view === "unknown");
</script>

<div class="gh-access docked mx-4 flex flex-col" data-testid="botGitHubAccessCard">
    <div class="gh-head">
        <span class="gh-logo" aria-hidden="true"><IconBrandGithub /></span>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="gh-from" dir="auto">{bot}</span>
            <b class="gh-title" dir="auto" data-testid="botGitHubAccessTitle">
                {#if view === "in"}
                    {text.titleIn({ name })}
                {:else if view === "waiting"}
                    {text.titleWaiting({ account: access.account })}
                {:else if view === "read_only"}
                    {text.titleReadOnly({ name })}
                {:else if view === "key_refused"}
                    {text.titleKeyRefused({ name })}
                {:else}
                    {text.titleNotLetIn({ name })}
                {/if}
            </b>
            <p class="gh-line m-0" dir="auto">
                {#if view === "checking"}
                    {text.checking()}
                {:else if view === "in"}
                    {told ? text.lineSent({ bot }) : text.lineIn({ bot })}
                {:else if view === "waiting"}
                    {text.lineWaiting({ name, bot })}
                {:else if view === "read_only"}
                    {text.lineReadOnly({ name, bot })}
                {:else if view === "key_refused"}
                    {look?.state === "key_unreadable"
                        ? text.lineKeyUnreadable({ name })
                        : text.lineKeyRefused({ name })}
                {:else if view === "unknown"}
                    {text.lineUnknown()}
                {:else if (look?.partly ?? access.partly) && !access.yours}
                    {text.linePartly({ account: access.account, name })}
                {:else if look?.yours ?? access.yours}
                    {text.lineYours()}
                {:else}
                    {text.lineOrg({ account: access.account })}
                {/if}
            </p>
        </div>
        <button
            type="button"
            class="gh-x"
            aria-label={text.close()}
            data-testid="botGitHubAccessClose"
            on:click={onClose}><IconX /></button
        >
    </div>

    {#if view === "in"}
        {#if told}
            <span class="gh-cta done" data-testid="botGitHubAccessDone"><IconCheck />{text.titleIn({ name })}</span>
        {:else}
            <button class="gh-cta" on:click={carryOn} data-testid="botGitHubAccessCarryOn">{text.carryOn()}</button>
        {/if}
    {:else if view === "waiting"}
        {#if look?.shareUrl}
            <button class="gh-row" on:click={() => void copyLink()} data-testid="botGitHubAccessCopy">
                {#if copied}<IconCheck />{text.copied()}{:else}<IconCopy />{text.copyLink()}{/if}
            </button>
        {/if}
        <button class="gh-row" on:click={ownCopy} data-testid="botGitHubAccessOwnCopy"
            ><IconGitFork />{text.ownCopy()}</button
        >
    {:else if view === "read_only"}
        <button class="gh-cta" on:click={ownCopy} data-testid="botGitHubAccessOwnCopy"
            ><IconGitFork />{text.ownCopy()}</button
        >
    {:else if view !== "checking"}
        {#if look?.letInUrl}
            <a
                class="gh-cta"
                href={look.letInUrl}
                target="_blank"
                rel="noopener noreferrer"
                on:click={wentToGitHub}
                data-testid="botGitHubAccessLetIn"
            >
                <IconExternalLink />{text.letIn({ name })}
            </a>
            {#if view === "offer"}<span class="gh-hint">{text.letInHint({ name })}</span>{/if}
        {/if}
        {#if canKey}
            {#if !keyOpen}
                <button class="gh-row" on:click={() => (keyOpen = true)} data-testid="botGitHubAccessUseKey"
                    ><IconKey />{view === "key_refused" ? text.newKey({ name }) : text.useKey({ name })}</button
                >
            {:else}
                <div class="gh-key" data-testid="botGitHubAccessKey">
                    <div class="gh-step">
                        <span class="gh-n">1</span>
                        <div class="gh-b">
                            <span class="gh-t">{text.keyStep1()}</span>
                            <span class="gh-m">{text.keyStep1Line({ name })}</span>
                            <a
                                class="gh-row small"
                                href={look?.keyPageUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid="botGitHubAccessKeyPage"><IconExternalLink />{text.openGitHub()}</a
                            >
                        </div>
                    </div>
                    <div class="gh-step">
                        <span class="gh-n">2</span>
                        <label class="gh-b">
                            <span class="gh-t">{text.keyStep2()}</span>
                            <input
                                class="gh-in"
                                type="password"
                                autocomplete="new-password"
                                spellcheck="false"
                                bind:value={key}
                                data-testid="botGitHubAccessKeyInput"
                            />
                        </label>
                    </div>
                    <span class="gh-hint"><IconLock />{text.keyLocked({ bot, name })}</span>
                    {#if problem}
                        <span class="gh-bad" role="status" data-testid="botGitHubAccessKeyProblem"
                            >{problemWords(problem)}</span
                        >
                    {/if}
                    <button
                        class="gh-cta"
                        disabled={!cleanKey(key) || busy}
                        on:click={() => void saveKey()}
                        data-testid="botGitHubAccessKeySave">{busy ? text.savingKey() : text.saveKey()}</button
                    >
                </div>
            {/if}
        {/if}
        {#if view === "key_refused" && look?.hasKey && (removedKeyId === undefined || removedKeyId !== (look.keyId ?? ""))}
            <button
                class="gh-row"
                disabled={removing}
                on:click={() => void removeKey()}
                data-testid="botGitHubAccessRemoveKey"
                ><IconTrash />{removing ? text.removingKey() : text.removeKey()}</button
            >
            {#if removeFailed}
                <span class="gh-bad" role="status" data-testid="botGitHubAccessRemoveProblem"
                    >{text.removeFailed()}</span
                >
            {/if}
        {/if}
        <button class="gh-quiet" on:click={onClose} data-testid="botGitHubAccessNotNow">{text.notNow()}</button>
    {/if}
    <span class="gh-who"><IconEye />{text.onlyYou({ bot })}</span>
</div>

<style>
    .gh-access {
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.22), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    /* Pinned above the message box like the Reconnect card: the chat above moves up to make room */
    .gh-access.docked {
        margin-bottom: 8px;
        max-height: 60vh;
        overflow-y: auto;
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.32), 0 -12px 32px -12px rgba(0, 0, 0, 0.6),
            0 0 24px -12px rgba(134, 41, 252, 0.55);
    }
    .gh-head {
        display: flex;
        align-items: flex-start;
        gap: 8px;
    }
    .gh-logo {
        display: grid;
        place-items: center;
        flex: none;
        width: 32px;
        height: 32px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.08);
    }
    .gh-logo :global(svg) {
        width: 18px;
        height: 18px;
    }
    .gh-from {
        font-size: 12px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .gh-x {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        margin: -10px -10px -10px 0;
        padding: 0;
        border: 0;
        background: none;
        color: rgba(255, 255, 255, 0.7);
        cursor: pointer;
    }
    .gh-x :global(svg) {
        width: 20px;
        height: 20px;
    }
    .gh-title {
        font-size: 14px;
        line-height: 19px;
    }
    .gh-line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.75);
    }
    .gh-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        text-decoration: none;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
        cursor: pointer;
    }
    .gh-cta:disabled {
        cursor: default;
        opacity: 0.55;
    }
    .gh-cta.done {
        background: rgba(74, 222, 128, 0.14);
        box-shadow: none;
        color: #bbf7d0;
    }
    .gh-row {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        min-height: 44px;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        text-decoration: none;
        cursor: pointer;
    }
    .gh-row.small {
        width: auto;
        min-height: 36px;
        align-self: flex-start;
        font-size: 13px;
    }
    .gh-cta :global(svg),
    .gh-row :global(svg) {
        width: 18px;
        height: 18px;
        flex: none;
    }
    .gh-quiet {
        align-self: center;
        min-height: 36px;
        padding: 0 12px;
        border: 0;
        background: none;
        color: rgba(255, 255, 255, 0.64);
        font-size: 13px;
        cursor: pointer;
    }
    .gh-hint {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12.5px;
        color: rgba(255, 255, 255, 0.64);
    }
    .gh-hint :global(svg) {
        width: 14px;
        height: 14px;
        flex: none;
    }
    .gh-bad {
        font-size: 12.5px;
        color: #fca5a5;
    }
    .gh-key {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 10px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.04);
    }
    .gh-step {
        display: flex;
        gap: 10px;
    }
    .gh-n {
        display: grid;
        place-items: center;
        flex: none;
        width: 24px;
        height: 24px;
        border-radius: 999px;
        background: rgba(167, 139, 250, 0.18);
        font-size: 12.5px;
        font-weight: 700;
        color: #c9b8ff;
    }
    .gh-b {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
    }
    .gh-t {
        font-size: 13.5px;
        font-weight: 600;
    }
    .gh-m {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .gh-in {
        width: 100%;
        height: 44px;
        box-sizing: border-box;
        padding: 0 12px;
        border: 1px solid rgba(167, 139, 250, 0.3);
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.25);
        color: #fff;
        font-size: 14px;
    }
    .gh-who {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: rgba(255, 255, 255, 0.5);
    }
    .gh-who :global(svg) {
        width: 1.2em;
        height: 1.2em;
    }
</style>
