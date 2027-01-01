<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { itemCount, listCollections, type Collection } from "./api";

    export let show: (collection: Collection) => void;
    /** Every collection, on the page "See all" opens. Without it, the first two on Discover. */
    export let all = false;
    export let showAll: () => void = () => undefined;
    $: w = savedWords($locale);
    let attempt = 0;
</script>

{#key attempt}
    {#await listCollections("curated") then collections}
        {@const rows = collections.filter((collection) => collection.entries.length)}
        {#if rows.length}
            {#if !all}
                <div class="between">
                    <h3>{w.collections}</h3>
                    {#if rows.length > 2}
                        <button type="button" class="text-action" data-testid="curatedAll" on:click={showAll}
                            >{w.seeAll}</button
                        >
                    {/if}
                </div>
            {/if}
            <div class="tiles">
                {#each all ? rows : rows.slice(0, 2) as collection (collection.id)}
                    <button type="button" class="row" data-testid="curatedCollection" on:click={() => show(collection)}>
                        <span class="collection-cover" aria-hidden="true" />
                        <span>
                            <bdi>{collection.title}</bdi>
                            <small>{w.byTeam} · {itemCount(collection, $locale)}</small>
                        </span>
                    </button>
                {/each}
            </div>
        {/if}
    {:catch}
        <div class="between">
            <small>{w.failed}</small><button type="button" class="text-action" on:click={() => attempt++}
                >{w.retry}</button
            >
        </div>
    {/await}
{/key}

<style>
    .tiles button.row {
        padding: 7px;
        gap: 7px;
        font-size: 13px;
    }
    .tiles .row bdi,
    .tiles .row small {
        white-space: nowrap;
        text-overflow: ellipsis;
        overflow: hidden;
    }
    .tiles .row small {
        font-size: 12px;
    }
</style>
