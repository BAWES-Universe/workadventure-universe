<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import PageNote from "../../../external-modules/bots/components/page/PageNote.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { loadMyBricks, myBricksStore } from "../MyBricksStore";
    import AppLogo from "./AppLogo.svelte";
    import AppsShell from "./AppsShell.svelte";
    import { connectApp } from "./ConnectApp";
    import { connectWaitsForList, type Connectable } from "./Connectable";
    import {
        parseDirectoryDetail,
        type DirectoryApp,
        type DirectoryDetail,
        type DirectoryGroup,
        type DirectoryHeading,
    } from "./Directory";
    import KeyConnectSheet from "./KeyConnectSheet.svelte";
    import { IconChecks, IconCurrencyDollar, IconLogin2, IconShieldLock } from "@wa-icons";

    /**
     * The page of an App the person has not connected yet: its picture and name, what it is, a Connect button that fits how it
     * connects (its own sign-in page, nothing at all, the person's own key, or "Ask for it" when Universe has to do a one-time
     * setup first), and what it can do under four headings. Once it is connected the App's own page (AppPage) takes over.
     */
    export let appKey: string;
    /** What the list already knew about it, shown while the page is read */
    export let row: DirectoryApp | undefined = undefined;
    export let groups: DirectoryGroup[] = [];
    export let onBack: () => void;
    /** The App is connected: its connection's id */
    export let onConnected: (appId: string) => void;
    /** The App was connected from a key sheet that had been closed meanwhile: the lists learn it, nothing opens */
    export let onConnectedQuietly: (appId: string) => void = () => {};
    /**
     * The App of Orbit's own list that Connect goes through instead, when there is one (GitHub through Universe's own GitHub App, which
     * Orbit no longer starts as a new ready-made connection). A person who already has a ready-made connection of this App keeps
     * signing in to that one, as before.
     */
    export let connectAs: Connectable | undefined = undefined;
    /** False while Orbit's own list is still being read: Connect waits for it, so it never takes the way that no longer works */
    export let connectReady = true;
    /** Whether Orbit's own list was read (false once its read failed): GitHub's Connect needs it to know which way it connects */
    export let listRead = true;
    /** Reads Orbit's own list again, on this page (Try again when it could not be read) */
    export let onReadListAgain: () => Promise<void> = async () => {};

    $: text = $LL.chat.brick.apps.directory;
    let detail: DirectoryDetail | undefined;
    let loadFailed = false;
    let reading = 0;
    let gone = false;

    // What the Connect button is doing: nothing, waiting for a sign-in window, or what went wrong
    let connecting = false;
    let problem: "blocked" | "stopped" | "unchecked" | "failed" | undefined;
    let keySheet = false;
    let asking = false;
    let askFailed = false;
    let askedNow = false;
    // "See all 49": every action, read only when asked for; hidden when Orbit does not send them
    let everyAction: DirectoryDetail["sampleActions"] | undefined;
    let everyCut = false;
    let seeAllBusy = false;
    let seeAllGone = false;
    let showAll = false;

    $: app = detail ?? row;
    $: name = app?.name ?? "";
    $: groupName = groups.find((one) => app?.groups[0] === one.key)?.name ?? "";
    $: asked = askedNow || (app?.asked ?? false);
    // The App signs people in itself, with no company in between: the page says what that means in three lines, then Connect
    $: ownWay = !!detail?.ownSignIn && detail.connect === "signIn";
    $: if (ownWay) loadMyBricks().catch((error: unknown) => console.warn(error));
    $: helper = $myBricksStore?.find((brick) => brick.isDefault) ?? $myBricksStore?.[0];
    // The list could not be read and this App may connect through it (GitHub, with no connection yet): nothing is started, the page says so
    $: listUnknown = connectReady && !!app && connectWaitsForList(listRead, app.key, app.connectionId);
    let readingList = false;

    async function readListAgain() {
        if (readingList) return;
        readingList = true;
        try {
            await onReadListAgain();
        } finally {
            // eslint-disable-next-line require-atomic-updates
            readingList = false;
        }
    }

    onDestroy(() => (gone = true));

    async function load() {
        const mine = ++reading;
        loadFailed = false;
        try {
            const parsed = parseDirectoryDetail(await botApiService.getAppDirectoryApp(appKey));
            if (!parsed) throw new Error("The App's page could not be read");
            if (mine === reading) detail = parsed;
        } catch (error) {
            console.warn("Could not read the App", error);
            if (mine === reading) loadFailed = true;
        }
    }

    /** One tap: the sign-in window opens in this same tap (nothing is awaited before it), and the page waits for its end */
    async function connect() {
        if (connecting || !app || !connectReady || listUnknown) return;
        connecting = true;
        problem = undefined;
        try {
            const result = await connectApp(
                connectAs && !app.connectionId
                    ? connectAs
                    : {
                          kind: "readyMade",
                          key: app.key,
                          name: app.name,
                          blurb: app.blurb,
                          connectionId: app.connectionId,
                          noSignIn: app.connect === "none",
                      }
            );
            if (gone) {
                // The person left this page while signing in: the lists still learn the connection (GitHub through Universe's own GitHub
                // App is not read again by the sign-in itself), and nothing opens
                if (result.status === "connected") onConnectedQuietly(result.appId);
                return;
            }
            if (result.status === "connected") onConnected(result.appId);
            else problem = result.status;
        } catch (error) {
            console.warn("Could not connect the App", error);
            if (!gone) problem = "failed";
        } finally {
            // eslint-disable-next-line require-atomic-updates
            connecting = false;
        }
    }

    async function ask() {
        if (asking || !app) return;
        asking = true;
        askFailed = false;
        try {
            await botApiService.askForApp(app.key);
            askedNow = true;
        } catch (error) {
            console.warn("Could not ask for the App", error);
            // It became ready between the page opening and the tap: the page is read again and shows Connect
            if ((error as { status?: number }).status === 409) await load();
            else askFailed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            asking = false;
        }
    }

    const KINDS: {
        heading: DirectoryHeading;
        kind: "kindLookUp" | "kindMake" | "kindChange" | "kindDelete";
        pill: "pillLookUp" | "pillMake" | "pillChange" | "pillDelete";
    }[] = [
        { heading: "looksUp", kind: "kindLookUp", pill: "pillLookUp" },
        { heading: "makesNew", kind: "kindMake", pill: "pillMake" },
        { heading: "changesThings", kind: "kindChange", pill: "pillChange" },
        { heading: "deletesOrSends", kind: "kindDelete", pill: "pillDelete" },
    ];

    async function seeAll() {
        if (everyAction) {
            showAll = true;
            return;
        }
        if (seeAllBusy) return;
        seeAllBusy = true;
        try {
            const parsed = parseDirectoryDetail(await botApiService.getAppDirectoryApp(appKey, { allActions: true }));
            if (gone) return;
            if (parsed?.allActions) {
                // eslint-disable-next-line require-atomic-updates
                everyAction = parsed.allActions;
                everyCut = parsed.allActionsCut;
                showAll = true;
            } else {
                seeAllGone = true;
            }
        } catch (error) {
            console.warn("Could not read every action of the App", error);
            if (!gone) seeAllGone = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            seeAllBusy = false;
        }
    }

    onMount(() => void load());
</script>

<AppsShell title={ownWay ? name : ""} backLabel={$LL.chat.brick.apps.backToApps()} {onBack} testId="appDirectoryPage">
    {#if app}
        <div class="dp-hero">
            <AppLogo {name} logo={app.logo} size={56} />
            <div class="dp-hero-tx">
                <h2 data-testid="appDirectoryName">{name}</h2>
                <span class="dp-m"
                    >{ownWay && detail
                        ? detail.blurb || detail.description
                        : groupName
                        ? text.heroLine({ group: groupName, count: app.actions })
                        : text.heroLineNoGroup({ count: app.actions })}</span
                >
            </div>
        </div>
    {/if}
    {#if detail && loadFailed}
        <!-- A reading again that failed (the page held what it had): what is shown may be out of date -->
        <p class="dp-bad" data-testid="appDirectoryReloadFailed">{text.loadAppFailed()}</p>
        <div class="dp-pad">
            <PageButton tall testId="appDirectoryReload" on:click={() => void load()}
                >{$LL.chat.brick.apps.tryAgain()}</PageButton
            >
        </div>
    {/if}
    {#if !detail}
        {#if loadFailed}
            <p class="dp-bad" data-testid="appDirectoryLoadFailed">{text.loadAppFailed()}</p>
            <div class="dp-pad">
                <PageButton tall testId="appDirectoryTryAgain" on:click={() => void load()}
                    >{$LL.chat.brick.apps.tryAgain()}</PageButton
                >
            </div>
        {:else}
            <PageNote>{$LL.chat.brick.apps.loading()}</PageNote>
        {/if}
    {:else}
        {#if ownWay}
            <ul class="dp-steps" data-testid="appDirectoryOwnSteps">
                <li>
                    <span class="dp-round dp-into" aria-hidden="true"><IconLogin2 font-size="20" /></span>
                    <span class="dp-step">
                        <b>{text.ownSignInTitle({ app: name })}</b>
                        <span>{text.ownSignInLine({ app: name })}</span>
                    </span>
                </li>
                <li>
                    <span class="dp-round" aria-hidden="true"><IconChecks font-size="20" /></span>
                    <span class="dp-step">
                        <b>{text.ownDoneTitle()}</b>
                        <span
                            >{helper
                                ? text.ownDoneLine({ brick: helper.name, app: name })
                                : text.ownDoneLineNoBrick({ app: name })}</span
                        >
                    </span>
                </li>
                <li data-testid="appDirectoryOwnFee">
                    <span class="dp-round" aria-hidden="true"><IconCurrencyDollar font-size="20" /></span>
                    <span class="dp-step">
                        <b>{text.ownFeeTitle()}</b>
                        <span>{text.ownFeeLine({ app: name })}</span>
                    </span>
                </li>
            </ul>
        {:else}
            <p class="dp-desc" data-testid="appDirectoryDescription">{detail.description}</p>
        {/if}

        {#if detail.connect === "setup"}
            {#if asked}
                <div class="dp-card ok" data-testid="appDirectoryAsked">
                    <span class="dp-ok">✓ {text.askedTitle({ app: name })}</span>
                    <span class="dp-sub">{text.askedLine()}</span>
                </div>
                <button type="button" class="dp-cta dis" disabled data-testid="appDirectoryAskedButton"
                    >{text.asked()}</button
                >
            {:else}
                <div class="dp-card" data-testid="appDirectorySetup">
                    <h3>{text.setupTitle()}</h3>
                    <span class="dp-sub">{text.setupLine({ app: name })}</span>
                </div>
                <button
                    type="button"
                    class="dp-cta"
                    disabled={asking}
                    data-testid="appDirectoryAsk"
                    on:click={() => void ask()}>{asking ? text.askingFor() : text.askForApp({ app: name })}</button
                >
                {#if askFailed}<p class="dp-bad" data-testid="appDirectoryAskFailed">{text.askFailed()}</p>{/if}
            {/if}
        {:else}
            {#if connecting && detail.connect === "signIn"}
                <div class="dp-card" data-testid="appDirectoryWaiting">{text.waitingFor({ app: name })}</div>
            {/if}
            {#if problem === "blocked"}
                <p class="dp-bad" data-testid="appDirectoryBlocked">⚠ {text.windowBlocked()}</p>
            {:else if problem === "stopped"}
                <p class="dp-bad" data-testid="appDirectoryStopped">⚠ {text.stopped()}</p>
            {:else if problem === "unchecked"}
                <p class="dp-bad" data-testid="appDirectoryUnchecked">⚠ {text.unchecked()}</p>
            {:else if problem === "failed"}
                <p class="dp-bad" data-testid="appDirectoryFailed">⚠ {text.connectFailed({ app: name })}</p>
            {/if}
            {#if problem && problem !== "unchecked"}
                <button
                    type="button"
                    class="dp-cta"
                    disabled={connecting}
                    data-testid="appDirectoryTryConnect"
                    on:click={() => void connect()}>{$LL.chat.brick.apps.tryAgain()}</button
                >
                <button
                    type="button"
                    class="dp-cta ghost"
                    data-testid="appDirectoryCancel"
                    on:click={() => (problem = undefined)}>{$LL.chat.brick.apps.cancel()}</button
                >
            {:else if !connecting && listUnknown}
                <p class="dp-bad" data-testid="appDirectoryListUnknown">⚠ {text.connectUnknown({ app: name })}</p>
                <button
                    type="button"
                    class="dp-cta"
                    disabled={readingList}
                    data-testid="appDirectoryReadListAgain"
                    on:click={() => void readListAgain()}>{$LL.chat.brick.apps.tryAgain()}</button
                >
            {:else if !connecting}
                {#if detail.connect === "key"}
                    <button
                        type="button"
                        class="dp-cta"
                        data-testid="appDirectoryConnect"
                        on:click={() => (keySheet = true)}>{text.connectApp({ app: name })}</button
                    >
                    <p class="dp-small">{text.keyNote({ app: name })}</p>
                {:else}
                    <button
                        type="button"
                        class="dp-cta"
                        class:own={ownWay}
                        disabled={!connectReady}
                        data-testid="appDirectoryConnect"
                        on:click={() => void connect()}>{text.connectApp({ app: name })}</button
                    >
                    {#if !ownWay}
                        <p class="dp-small">
                            {detail.connect === "none"
                                ? text.noSignInNote({ app: name })
                                : text.signInNote({ app: name })}
                        </p>
                    {/if}
                    {#if detail.ownSignIn}
                        <p class="dp-small dp-where" data-testid="appDirectoryOwnAddress">
                            {text.ownAddress({ address: detail.ownSignIn.host })}
                        </p>
                        {#if !detail.ownSignIn.secure}
                            <p class="dp-small dp-unsafe" data-testid="appDirectoryOwnInsecure">
                                ⚠ {text.ownInsecure()}
                            </p>
                        {/if}
                    {/if}
                {/if}
            {:else if detail.connect !== "signIn"}
                <button type="button" class="dp-cta dis" disabled data-testid="appDirectoryConnecting"
                    >{text.connectingApp()}</button
                >
            {/if}
        {/if}

        {#if !ownWay}
            <div class="dp-card" data-testid="appDirectoryCan">
                <h3>{text.whatItCan()}</h3>
                {#if detail.actionsByHeading}
                    {@const by = detail.actionsByHeading}
                    <div class="dp-kinds">
                        {#each KINDS as one (one.heading)}
                            <span data-testid="appDirectoryKind">{text[one.kind]({ count: by[one.heading] })}</span>
                        {/each}
                    </div>
                    {#each showAll && everyAction ? everyAction : detail.sampleActions.slice(0, 3) as action (action.name)}
                        <div class="dp-act" data-testid="appDirectorySample">
                            <span>{action.name}</span>
                            <span class="dp-pill"
                                >{text[
                                    KINDS.find((one) => one.heading === action.heading)?.pill ?? "pillChange"
                                ]()}</span
                            >
                        </div>
                    {/each}
                    {#if showAll && everyCut}
                        <span class="dp-sub" data-testid="appDirectoryCut"
                            >{text.actionsCut({ count: everyAction?.length ?? 0 })}</span
                        >
                    {/if}
                    {#if showAll}
                        <button
                            type="button"
                            class="dp-more"
                            data-testid="appDirectoryShowFewer"
                            on:click={() => (showAll = false)}>{text.showFewer()}</button
                        >
                    {:else if !seeAllGone && detail.actions > detail.sampleActions.slice(0, 3).length}
                        <button
                            type="button"
                            class="dp-more"
                            disabled={seeAllBusy}
                            data-testid="appDirectorySeeAll"
                            on:click={() => void seeAll()}>{text.seeAllActions({ count: detail.actions })}</button
                        >
                    {/if}
                {:else}
                    <span class="dp-sub" data-testid="appDirectoryNotRead">{text.actionsNotRead({ app: name })}</span>
                {/if}
            </div>
            {#if detail.connect !== "setup"}
                <p class="dp-note"><IconShieldLock font-size="16" /><span>{text.afterConnect()}</span></p>
            {/if}
        {/if}
    {/if}
</AppsShell>

{#if keySheet && detail}
    <KeyConnectSheet
        appName={name}
        appKey={detail.key}
        fields={detail.keyFields}
        guideUrl={detail.guideUrl}
        onClose={() => (keySheet = false)}
        onSetupNeeded={() => {
            // Orbit says this App needs its one-time setup first: read it again, and the page asks for the setup
            keySheet = false;
            void load();
        }}
        onConnected={(id, abandoned) => {
            // A sheet closed meanwhile may have been opened again: only the sheet that is still the one shown is closed
            if (!abandoned) keySheet = false;
            if (abandoned) onConnectedQuietly(id);
            else onConnected(id);
        }}
    />
{/if}

<style>
    .dp-hero {
        display: flex;
        align-items: center;
        gap: 14px;
        margin: 4px 4px 8px;
    }
    .dp-hero-tx {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    h2 {
        margin: 0;
        font-size: 21px;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 700;
        line-height: 1.2;
        overflow-wrap: anywhere;
    }
    h3 {
        margin: 0 0 8px;
        font-size: 14px;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 700;
        line-height: 1.3;
    }
    .dp-more {
        margin: 0;
        padding: 10px 0 2px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        color: #b9a6ff;
        text-align: start;
        cursor: pointer;
    }
    .dp-m {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.6);
    }
    .dp-desc {
        margin: 0 4px 6px;
        font-size: 14px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.8);
    }
    .dp-bad {
        margin: 0;
        padding: 0 4px;
        font-size: 13px;
        color: #ff8a7a;
    }
    .dp-pad {
        padding: 0 4px;
    }
    .dp-cta {
        display: block;
        width: 100%;
        margin: 4px 0 2px;
        padding: 13px;
        border: 0;
        border-radius: 12px;
        background: #4c35b5;
        font: inherit;
        font-size: 15px;
        font-weight: 600;
        color: #fff;
        text-align: center;
        cursor: pointer;
    }
    .dp-cta:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .dp-cta.own {
        margin-top: 12px;
        padding: 15px;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .dp-where {
        text-align: center;
    }
    .dp-steps {
        display: flex;
        flex-direction: column;
        gap: 18px;
        margin: 10px 0 6px;
        padding: 0 4px;
        list-style: none;
    }
    .dp-steps li {
        display: flex;
        align-items: flex-start;
        gap: 12px;
    }
    .dp-round {
        display: grid;
        place-items: center;
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: rgba(134, 41, 252, 0.22);
        color: #c7b2ff;
    }
    /* Into the door, the way the line reads */
    :global([dir="rtl"]) .dp-into :global(svg) {
        transform: scaleX(-1);
    }
    .dp-step {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        font-size: 13.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.65);
        overflow-wrap: anywhere;
    }
    .dp-step b {
        font-size: 15px;
        color: #fff;
    }
    .dp-cta.ghost {
        background: #24212d;
        color: #eee;
    }
    .dp-cta.dis,
    .dp-cta:disabled {
        background: #2a2735;
        color: rgba(255, 255, 255, 0.45);
        cursor: default;
    }
    .dp-small {
        margin: 2px 0 6px;
        font-size: 12.5px;
        line-height: 1.4;
        text-align: center;
        color: rgba(244, 242, 250, 0.6);
        overflow-wrap: anywhere;
    }
    .dp-unsafe {
        color: #f0c97a;
    }
    .dp-card {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin: 8px 2px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #1c1925;
        font-size: 14px;
    }
    .dp-card.ok {
        background: #1a2a22;
    }
    .dp-ok {
        font-size: 14px;
        color: #7ee2a8;
    }
    .dp-sub {
        font-size: 13.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.8);
    }
    .dp-kinds {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 8px;
    }
    .dp-kinds span {
        padding: 4px 9px;
        border-radius: 8px;
        background: #24212d;
        font-size: 12px;
    }
    .dp-act {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 6px 0;
        border-top: 1px solid #26232f;
        font-size: 13.5px;
    }
    .dp-act:first-of-type {
        border-top: 0;
    }
    .dp-pill {
        flex: none;
        padding: 3px 8px;
        border-radius: 999px;
        background: #2a2735;
        font-size: 11.5px;
        color: #cfc8e6;
    }
    .dp-note {
        display: flex;
        gap: 8px;
        margin: 10px 6px;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.6);
    }
    .dp-note :global(svg) {
        flex: none;
        margin-top: 1px;
    }
</style>
