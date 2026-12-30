<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { itemCount, listCollections, type Collection } from "./api";
    import CollectionForm from "./CollectionForm.svelte";

    export let compact = false;
    export let show: (collection: Collection) => void;
    $: w = savedWords($locale);
    let create = false;
    let attempt = 0;
</script>

<div class="stack">
    {#if compact}
        <slot />
    {:else}
        <h2>{w.yourCollections}</h2>
        <small>{w.privateNote}</small>
        {#if create}
            <CollectionForm saved={show} close={() => (create = false)} />
        {:else}
            <button type="button" class="primary" on:click={() => (create = true)}>＋ {w.newCollection}</button>
        {/if}
    {/if}
    {#key attempt}
        {#await listCollections("mine")}
            <progress aria-label={w.yourCollections} />
        {:then mine}
            <div class:tiles={compact} class:stack={!compact}>
                {#each mine as collection (collection.id)}
                    <button type="button" class="row" on:click={() => show(collection)}>
                        <span class="collection-cover" aria-hidden="true" />
                        <span>
                            <bdi>{collection.title}</bdi>
                            <small>
                                {w[collection.state]} · {itemCount(collection, $locale)}
                                {#if collection.entries.some((entry) => entry.reviewReplacement)} · {w.replacement}{/if}
                            </small>
                        </span>
                    </button>
                {:else}
                    <small>{w.empty}</small>
                {/each}
            </div>
        {:catch}
            <p role="alert">{w.failed}</p>
            <button type="button" on:click={() => attempt++}>{w.retry}</button>
        {/await}
    {/key}
</div>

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
