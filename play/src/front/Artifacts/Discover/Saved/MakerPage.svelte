<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { openProject } from "../../DailyPublishing/calendar";
    import { imageSource, makerPage, type Collection } from "./api";
    import ShareAddress from "./ShareAddress.svelte";

    export let handle: string | undefined;
    export let showCollection: (collection: Collection) => void;
    $: w = savedWords($locale);
    let attempt = 0;
</script>

{#key attempt}
    {#await makerPage(handle ? { action: "get", handle } : { action: "preview" })}
        <progress aria-label={w.maker} />
    {:then maker}
        <div class="stack" data-testid="publicMaker">
            <div class="person">
                <span class="avatar" aria-hidden="true">
                    {#each maker.picture as layer, position (position)}
                        {@const src = imageSource(layer)}
                        {#if src}<img {src} alt="" referrerpolicy="no-referrer" />{/if}
                    {:else}
                        {maker.name.slice(0, 1)}
                    {/each}
                </span>
                <div>
                    <h2><bdi>{maker.name}</bdi></h2>
                    <small dir="ltr">@{maker.handle}</small>
                    {#if maker.bio}<p class="bio" dir="auto">{maker.bio}</p>{/if}
                </div>
            </div>
            {#if handle}
                <div class="buttons"><ShareAddress resource={{ maker }} /></div>
            {/if}
            {#if maker.pin}
                {@const pin = maker.pin}
                <h3>{w.pinned}</h3>
                <button type="button" class="row" on:click={() => openProject({ ...pin, makerName: maker.name })}>
                    <span class="cover" aria-hidden="true" />
                    <span
                        ><bdi>{pin.title}</bdi>{#if pin.why}<small dir="auto">{pin.why}</small>{/if}</span
                    >
                </button>
            {/if}
            {#if maker.items.length}
                <h3>{w.work}</h3>
                <div class="tiles">
                    {#each maker.items as entry (entry.kind + entry.subjectId)}
                        <slot {entry} />
                    {/each}
                </div>
            {/if}
            {#if maker.collections.length}
                <h3>{w.collections}</h3>
                {#each maker.collections as collection (collection.id)}
                    <button class="row" type="button" on:click={() => showCollection(collection)}>
                        <span class="cover" aria-hidden="true" />
                        <span><bdi>{collection.title}</bdi><small>{collection.intro}</small></span>
                    </button>
                {/each}
            {/if}
        </div>
    {:catch}
        <p role="alert">{w.failed}</p>
        <button type="button" on:click={() => attempt++}>{w.retry}</button>
    {/await}
{/key}

<style>
    .person {
        display: flex;
        align-items: center;
        gap: 13px;
        margin-block: 4px;
    }
    .avatar {
        width: 64px;
        height: 64px;
        display: grid;
        place-items: center;
        border-radius: 15px;
        position: relative;
        background: #26233a;
        overflow: hidden;
        flex: none;
        font-size: 24px;
    }
    .avatar img {
        position: absolute;
        width: 300%;
        height: 400%;
        max-width: none;
        inset-block-start: 0;
        left: -100%;
        image-rendering: pixelated;
    }
</style>
