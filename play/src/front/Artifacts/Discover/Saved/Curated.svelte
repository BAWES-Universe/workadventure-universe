<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { listCollections, type Collection } from "./api";
    export let show: (collection: Collection) => void;
    $: w = savedWords($locale);
    let attempt = 0;
</script>

{#key attempt}
    {#await listCollections("curated") then collections}
        {#each collections as collection (collection.id)}
            {#if collection.entries.length}
                <section aria-label={collection.title}>
                    <div class="between">
                        <h3><bdi>{collection.title}</bdi></h3>
                        <button
                            type="button"
                            class="text-action"
                            data-testid="curatedCollection"
                            on:click={() => show(collection)}>{w.seeAll}</button
                        >
                    </div>
                    <small>{w.byTeam}</small>
                    <div class="strip">
                        {#each collection.entries as entry (entry.kind + entry.subjectId)}
                            <slot {entry} />
                        {/each}
                    </div>
                </section>
            {/if}
        {/each}
    {:catch}
        <div class="between">
            <small>{w.failed}</small><button type="button" class="text-action" on:click={() => attempt++}
                >{w.retry}</button
            >
        </div>
    {/await}
{/key}
