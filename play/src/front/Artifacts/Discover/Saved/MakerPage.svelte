<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { fill } from "../../../../i18n/library";
    import Cover from "../Cover.svelte";
    import { openProject } from "../../DailyPublishing/calendar";
    import { creationCount, makerPage, webAddress, type Collection, type Entry } from "./api";
    import { showBrickCardOf } from "./brickCard";
    import BrickChips from "./BrickChips.svelte";
    import ShareAddress from "./ShareAddress.svelte";
    import { IconChevronLeft } from "@wa-icons";

    // Types the entry each slot receives (let:entry). Svelte reads this interface; nothing in the script does.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    interface $$Slots {
        default: { entry: Entry; by: string };
    }
    /** Without a handle this is your own page, as others see it. */
    export let handle: string | undefined;
    export let back: () => void;
    export let showCollection: (collection: Collection) => void;
    $: w = savedWords($locale);
    let attempt = 0;
    // Friends and chats reach much of the game, so they are loaded only when there is someone to reach
    const people = () => import("./PersonButtons.svelte");
    const openBrick = (brick: { id: string; name: string }) =>
        void showBrickCardOf(brick).catch((error) => console.error(error));
    $: page = read(handle, attempt);
    // Read again on a retry
    function read(of: string | undefined, _attempt: number) {
        return makerPage(of ? { action: "get", handle: of } : { action: "preview" });
    }
</script>

{#key attempt}
    <div class="page">
        <!-- The page's own back and share, in one row over its picture -->
        <div class="page-bar">
            <button type="button" class="round" data-testid="savedBack" aria-label={w.back} on:click={back}>
                <span class="arrow" aria-hidden="true"><IconChevronLeft font-size="20" /></span>
            </button>
            {#await page then maker}
                {#if handle || maker.items.length || maker.collections.length}
                    <ShareAddress resource={{ maker }} icon />
                {/if}
            {:catch}
                <!-- Said below, with the way to try again -->
            {/await}
        </div>
        {#await page}
            <div class="cover" />
            <progress aria-label={w.maker} />
        {:then maker}
            {@const work = maker.items.filter(
                (entry) =>
                    entry.kind !== "artifact" ||
                    entry.subjectId !== maker.pin?.artifactId ||
                    entry.version !== maker.pin?.version
            )}
            <div class="stack" data-testid="publicMaker">
                <div class="cover">
                    <span class="avatar" aria-hidden="true">
                        {#each maker.picture as layer, position (position)}
                            {@const src = webAddress(layer)}
                            {#if src}<img
                                    {src}
                                    alt=""
                                    loading="lazy"
                                    draggable="false"
                                    referrerpolicy="no-referrer"
                                />{/if}
                        {:else}
                            {maker.name.slice(0, 1)}
                        {/each}
                    </span>
                </div>
                <header>
                    <h2><bdi>{maker.name}</bdi></h2>
                    {#if maker.bio}<p class="bio" dir="auto">{maker.bio}</p>{/if}
                    {#if maker.links?.length}
                        <div class="links">
                            {#each maker.links as link, position (position)}
                                {@const href = webAddress(link.url)}
                                {#if href}
                                    <a {href} target="_blank" rel="noopener noreferrer nofollow ugc" dir="auto"
                                        >{link.label}</a
                                    >
                                {/if}
                            {/each}
                        </div>
                    {/if}
                    <!-- The page's stars line goes here when stars ship -->
                    {#if maker.person}
                        {#await people() then buttons}
                            <svelte:component this={buttons.default} person={maker.person} name={maker.name} />
                        {/await}
                    {/if}
                </header>
                {#if maker.bricks?.length}
                    <h3>{fill(w.bricksOf, { name: maker.name })}</h3>
                    <BrickChips bricks={maker.bricks} open={openBrick} />
                {/if}
                {#if maker.pin}
                    {@const pin = maker.pin}
                    <h3>{w.pinned}</h3>
                    <div class="tiles">
                        <button
                            type="button"
                            class="pin"
                            on:click={() => openProject({ ...pin, makerName: maker.name })}
                        >
                            <Cover
                                item={{ subjectId: pin.artifactId, version: pin.version, pictures: pin.pictures }}
                                format={pin.kind === "app" || pin.kind === "markdown" || pin.kind === "svg"
                                    ? pin.kind
                                    : "page"}
                            />
                            <bdi>{pin.title}</bdi>
                            {#if pin.why}<small dir="auto">{pin.why}</small>{/if}
                        </button>
                    </div>
                {/if}
                {#if work.length}
                    <h3>{fill(w.theyMade, { name: maker.name })}</h3>
                    <div class="tiles">
                        {#each work as entry (entry.kind + entry.subjectId)}
                            <slot {entry} by={entry.brickName ? fill(w.withOnly, { brick: entry.brickName }) : ""} />
                        {/each}
                    </div>
                {/if}
                {#if maker.collections.length}
                    <h3>{w.collections}</h3>
                    {#each maker.collections as collection (collection.id)}
                        <button class="row" type="button" on:click={() => showCollection(collection)}>
                            <span class="collection-cover" aria-hidden="true" />
                            <span>
                                <bdi>{collection.title}</bdi>
                                <small>{creationCount(collection.entries.length, $locale)}</small>
                                {#if collection.intro}<small dir="auto">{collection.intro}</small>{/if}
                            </span>
                        </button>
                    {/each}
                {/if}
            </div>
        {:catch}
            <div class="cover" />
            <p role="alert">{w.failed}</p>
            <button type="button" on:click={() => attempt++}>{w.retry}</button>
        {/await}
    </div>
{/key}

<style>
    .page {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 10px;
    }
    .page-bar {
        position: absolute;
        z-index: 2;
        inset-block-start: 10px;
        inset-inline: 10px;
        display: flex;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 6px;
    }
    .page-bar button.round {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: #0f0d15b8;
    }
    .page-bar :global(button.icon) {
        border: 0;
        background: #0f0d15b8;
    }
    .arrow {
        display: flex;
    }
    :global([dir="rtl"]) .arrow {
        transform: rotate(180deg);
    }
    /* Nothing stores a picture of a person's place yet, so the picture behind their avatar is a plain wash */
    .cover {
        position: relative;
        height: 150px;
        /* Edge to edge: the window's list is padded by 16px */
        margin-inline: -16px;
        background: radial-gradient(ellipse at top right, #6436be, transparent 70%),
            linear-gradient(160deg, #3a2d63, #1b1730);
    }
    .cover .avatar {
        position: absolute;
        inset-inline-start: calc(50% - 32px);
        inset-block-end: 14px;
    }
    header {
        display: grid;
        justify-items: center;
        gap: 6px;
        text-align: center;
    }
    .saved-gallery header h2,
    header h2 {
        font-size: 24px;
    }
    h3 {
        margin-top: 10px;
    }
    :global(.saved-gallery) h3 {
        color: #c7b9ff;
        font-size: 13.5px;
    }
    button.pin {
        display: grid;
        gap: 4px;
        padding: 0;
        background: transparent;
        border: 0;
        text-align: start;
    }
    .links {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 4px 14px;
        overflow-wrap: anywhere;
    }
    .links a {
        color: #c6b9ff;
        font-weight: 600;
        text-decoration: none;
    }
    .links a:hover,
    .links a:focus-visible {
        text-decoration: underline;
    }
    .avatar {
        width: 64px;
        height: 64px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        border: 2px solid #ffffff2e;
        background: #4b3a86;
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
