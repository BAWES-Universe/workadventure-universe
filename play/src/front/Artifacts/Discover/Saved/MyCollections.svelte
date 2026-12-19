<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { listCollections, type Collection } from "./api";
    import CollectionForm from "./CollectionForm.svelte";

    export let show: (collection: Collection) => void;
    $: w = savedWords($locale);
    let create = false;
    let attempt = 0;
</script>

<div class="stack">
    <h2>{w.yourCollections}</h2>
    <small>{w.privateNote}</small>
    {#if create}
        <CollectionForm saved={show} close={() => (create = false)} />
    {:else}
        <button type="button" class="primary" on:click={() => (create = true)}>＋ {w.newCollection}</button>
    {/if}
    {#key attempt}
        {#await listCollections("mine")}
            <progress aria-label={w.yourCollections} />
        {:then mine}
            {#each mine as collection (collection.id)}
                <button type="button" class="row" on:click={() => show(collection)}>
                    <span class="cover" aria-hidden="true" />
                    <span>
                        <bdi>{collection.title}</bdi>
                        <small
                            >{w[collection.state]}{#if collection.entries.some((entry) => entry.reviewReplacement)}
                                · {w.replacement}{/if}</small
                        >
                    </span>
                </button>
            {/each}
        {:catch}
            <p role="alert">{w.failed}</p>
            <button type="button" on:click={() => attempt++}>{w.retry}</button>
        {/await}
    {/key}
</div>
