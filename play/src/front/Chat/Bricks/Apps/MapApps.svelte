<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import AddAppSheet from "./AddAppSheet.svelte";
    import AppDirectoryPage from "./AppDirectoryPage.svelte";
    import AppListRow from "./AppListRow.svelte";
    import AppSheet from "./AppSheet.svelte";
    import { listedTwinOf, parseCatalog, type Connectable } from "./Connectable";
    import type { DirectoryApp } from "./Directory";
    import { createDirectoryFeed } from "./DirectoryFeed";
    import { parseMapShares, type MapShares, type MyShareable } from "./MapShare";
    import MapShareSheet from "./MapShareSheet.svelte";
    import MapYourApps from "./MapYourApps.svelte";

    /**
     * Adding an App to a map Brick (approved 24 Dec 2026): the person's own connected Apps, each with Add, then every other App,
     * each to sign in to first. Nothing is given to the Brick until the person chooses who may use it.
     */
    export let botId: string;
    export let onClose: () => void;
    export let onDone: (serverId: string) => void;

    $: words = $LL.chat.brick.apps.mapBot;
    $: directory = $LL.chat.brick.apps.directory;
    $: form = $LL.chat.brick.apps.mapForm;
    const feed = createDirectoryFeed((query) => botApiService.getAppDirectory(query));
    let adding = false;
    let shares: MapShares | undefined;
    /** The person's own connected Apps could not be read: said, with a way to ask again */
    let sharesFailed = false;
    let query = "";
    /** The App whose own page is open, to sign in to it */
    let opened: DirectoryApp | undefined;
    /** The App being given to the Brick */
    let sharing: MyShareable | undefined;
    let catalogue: Connectable[] | undefined;
    let catalogueSettled = false;

    $: has = new Set([...(shares?.shares ?? []), ...(shares?.mine ?? [])].map((app) => app.connectionId));
    $: yours = (shares?.mine ?? []).filter((app) => app.name.toLowerCase().includes(query.trim().toLowerCase()));
    // An App the person has connected is listed above, or is on the Brick already
    $: others = $feed.apps.filter((app) => !app.connectionId || !has.has(app.connectionId));

    async function loadShares() {
        sharesFailed = false;
        try {
            shares = parseMapShares(await botApiService.getSharedApps(botId));
        } catch (error) {
            console.warn("Could not read the Brick's shared Apps", error);
            sharesFailed = true;
        }
    }

    async function loadCatalogue() {
        try {
            catalogue = parseCatalog(await botApiService.getAppCatalog()) ?? catalogue;
        } catch (error) {
            console.warn("Could not read the Apps to connect", error);
        } finally {
            catalogueSettled = true;
        }
    }

    /** An App of the person's that was just connected: who may use it is chosen next */
    async function connected(connectionId: string, name = opened?.name ?? "") {
        opened = undefined;
        adding = false;
        await loadShares();
        sharing = shares?.mine.find((app) => app.connectionId === connectionId) ?? { connectionId, name };
        feed.retry();
    }

    onMount(() => {
        feed.retry();
        loadShares().catch((error) => console.error(error));
        loadCatalogue().catch((error) => console.error(error));
    });
    onDestroy(() => feed.destroy());
</script>

{#if adding}
    <AddAppSheet mapBotId={botId} {onDone} {onClose} onShare={(app) => void connected(app.connectionId, app.name)} />
{:else if sharing && shares}
    <MapShareSheet
        {botId}
        botName={shares.botName}
        connectionId={sharing.connectionId}
        appName={sharing.name}
        share={shares.shares.find((one) => one.mine && one.connectionId === sharing?.connectionId)}
        roles={shares.roles}
        onClose={() => (sharing = undefined)}
        onSaved={onDone}
    />
{:else if sharing}
    <AppSheet title={sharing.name} onClose={() => (sharing = undefined)} closeLabel={form.close()}>
        <p role="alert">{words.failed()}</p>
        <PageButton on:click={() => void loadShares()}>{form.tryAgain()}</PageButton>
    </AppSheet>
{:else if opened}
    <AppSheet title={opened.name} hideTitle fill testId="map-app-page" onClose={() => (opened = undefined)}>
        {#key opened.key}
            <AppDirectoryPage
                appKey={opened.key}
                row={opened}
                connectAs={listedTwinOf(catalogue, opened.key)}
                connectReady={catalogueSettled}
                listRead={catalogue !== undefined}
                onReadListAgain={loadCatalogue}
                onBack={() => (opened = undefined)}
                onConnected={(appId) => void connected(appId)}
                onConnectedQuietly={() => void loadShares()}
            />
        {/key}
    </AppSheet>
{:else}
    <AppSheet title={words.title()} {onClose} closeLabel={form.close()} testId="map-app-directory" stickyButtons>
        <input
            type="search"
            aria-label={directory.search()}
            placeholder={directory.search()}
            data-testid="map-app-search"
            value={query}
            on:input={(event) => {
                query = event.currentTarget.value;
                feed.setQuery(query);
            }}
        />
        {#if sharesFailed}
            <p role="alert">{$LL.chat.brick.apps.loadFailed()}</p>
            <PageButton on:click={() => void loadShares()}>{form.tryAgain()}</PageButton>
        {/if}
        <MapYourApps apps={yours} onAdd={(app) => (sharing = app)} />
        <span class="sec">{words.moreApps()}</span>
        {#if $feed.loading}
            <p role="status">{directory.loadingList()}</p>
        {:else if $feed.failed}
            <p role="alert">{directory.listFailedTitle()}</p>
            <PageButton on:click={() => feed.retry()}>{form.tryAgain()}</PageButton>
        {:else}
            <div>
                {#each others as app (app.key)}
                    <AppListRow
                        name={app.name}
                        logo={app.logo}
                        hint={app.blurb}
                        badge={{ label: words.signIn(), tone: "plain" }}
                        testId="map-app-row"
                        onTap={() => (opened = app)}
                    />
                {:else}
                    <p>{directory.noAppCalled({ query: $feed.q })}</p>
                {/each}
            </div>
            {#if $feed.failedMore}<p role="alert">{directory.moreFailed()}</p>{/if}
            {#if $feed.nextCursor}
                <PageButton disabled={$feed.loadingMore} on:click={() => feed.more()}
                    >{$feed.loadingMore ? directory.showingMore() : directory.showMore()}</PageButton
                >
            {/if}
        {/if}
        <svelte:fragment slot="buttons">
            <PageButton tall go testId="map-app-custom" on:click={() => (adding = true)}>{form.title()}</PageButton>
        </svelte:fragment>
    </AppSheet>
{/if}

<style>
    input {
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.06);
        color: white;
        font: inherit;
        width: 100%;
        padding: 12px;
    }
    input:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .sec {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
    p {
        margin: 0;
        color: rgba(244, 242, 250, 0.8);
        font-size: 14px;
    }
</style>
