<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import AddAppSheet from "./AddAppSheet.svelte";
    import AppListRow from "./AppListRow.svelte";
    import AppSheet from "./AppSheet.svelte";
    import { createDirectoryFeed } from "./DirectoryFeed";

    export let botId: string;
    export let onClose: () => void;
    export let onDone: (serverId: string) => void;

    $: words = $LL.chat.brick.apps.mapBot;
    $: directory = $LL.chat.brick.apps.directory;
    $: form = $LL.chat.brick.apps.mapForm;
    const feed = createDirectoryFeed((query) => botApiService.getAppDirectory(query));
    let selected = "";
    let adding = false;
    onMount(() => feed.retry());
    onDestroy(() => feed.destroy());
</script>

{#if adding}
    <AddAppSheet mapBotId={botId} mapAppName={selected} {onDone} {onClose} />
{:else}
    <AppSheet
        title={words.title()}
        sub={words.private()}
        {onClose}
        closeLabel={form.close()}
        testId="map-app-directory"
        stickyButtons
    >
        <input
            type="search"
            aria-label={directory.search()}
            placeholder={directory.search()}
            data-testid="map-app-search"
            on:input={(event) => {
                selected = "";
                feed.setQuery(event.currentTarget.value);
            }}
        />
        {#if $feed.loading}
            <p role="status">{directory.loadingList()}</p>
        {:else if $feed.failed}
            <p role="alert">{directory.listFailedTitle()}</p>
            <PageButton on:click={() => feed.retry()}>{form.tryAgain()}</PageButton>
        {:else}
            <div>
                {#each $feed.apps as app (app.key)}
                    <!-- A directory connectionId belongs to the viewer. Never grant it to this bot. -->
                    <AppListRow
                        name={app.name}
                        logo={app.logo}
                        hint={app.blurb}
                        testId="map-app-row"
                        onTap={() => (selected = app.name)}
                    />
                    {#if selected === app.name}
                        <p role="status">{words.listed({ name: selected })}</p>
                    {/if}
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
    p {
        margin: 0;
        color: rgba(244, 242, 250, 0.8);
        font-size: 14px;
    }
</style>
