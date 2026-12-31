<script lang="ts">
    // "Your uploads": every upload this person may change, with where each one is placed, changed without placing it
    // first. Map editors see everyone's, with who added each.
    import { createEventDispatcher, onDestroy } from "svelte";
    import { LL } from "../../../../i18n/i18n-svelte";
    import type { EntityVariant } from "../../../Phaser/Game/MapEditor/Entities/EntityVariant";
    import EntityImage from "../EntityEditor/EntityItem/EntityImage.svelte";
    import PanelHeader from "./PanelHeader.svelte";
    import type { PlacedIn } from "./uploadCopies";
    import { uploadOwnerView } from "./uploadOwner";
    import type { Viewer } from "./uploadOwner";
    import { IconChevronRight, IconCloudUpload, IconSearch } from "@wa-icons";

    export let uploads: EntityVariant[];
    export let viewer: Viewer;
    export let canUpload: boolean;
    export let loadPlacedIn: (id: string) => Promise<PlacedIn[]>;

    const dispatch = createEventDispatcher<{ back: undefined; open: EntityVariant; add: undefined }>();

    let searchTerm = "";
    $: term = searchTerm.trim().toLowerCase();
    $: shown = uploads.filter((variant) => variant.defaultPrefab.name.toLowerCase().includes(term));

    // Where each one is placed, asked one after another so a long list does not ask for everything at once. A room
    // this person may not look into leaves its line empty.
    let places: Record<string, { total: number; rooms: number } | undefined> = {};
    const asked = new Set<string>();
    let queue = Promise.resolve();
    let closed = false;

    $: for (const variant of uploads) ask(variant.id);

    function ask(id: string) {
        if (asked.has(id)) return;
        asked.add(id);
        queue = queue.then(async () => {
            if (closed) return;
            try {
                const placed = await loadPlacedIn(id);
                places = {
                    ...places,
                    [id]: { total: placed.reduce((sum, room) => sum + room.count, 0), rooms: placed.length },
                };
            } catch (e) {
                console.warn("Could not look up where an upload is placed", e);
            }
        });
    }

    onDestroy(() => (closed = true));
</script>

<PanelHeader
    title={$LL.mapEditor.edit.uploads.title()}
    subtitle={$LL.mapEditor.edit.uploads.subtitle()}
    onBack={() => dispatch("back")}
    backLabel={$LL.mapEditor.edit.areas.back()}
/>
<label class="em-search">
    <IconSearch font-size="16" />
    <input
        type="search"
        bind:value={searchTerm}
        placeholder={$LL.mapEditor.edit.uploads.search()}
        data-testid="uploads-search"
    />
</label>
<div class="em-list">
    {#if shown.length === 0}
        <p class="em-note">{$LL.mapEditor.edit.uploads.none()}</p>
    {/if}
    {#each shown as variant (variant.id)}
        {@const prefab = variant.defaultPrefab}
        {@const owner = uploadOwnerView(prefab, viewer)}
        {@const placed = places[variant.id]}
        <button type="button" class="em-item" data-testid="upload-row" on:click={() => dispatch("open", variant)}>
            <span class="em-pic">
                <!-- A replaced picture has a new address: the image starts over with it -->
                {#key prefab.imagePath}
                    <EntityImage classNames="em-item-img" imageSource={prefab.imagePath} imageAlt="" />
                {/key}
            </span>
            <span class="em-text">
                <span class="em-name">{prefab.name}</span>
                <span class="em-sub">
                    {#if placed}
                        {placed.total === 0
                            ? $LL.mapEditor.edit.uploads.notPlaced()
                            : $LL.mapEditor.edit.uploads.places({ places: placed.total, rooms: placed.rooms })}
                    {/if}
                    {#if owner.owner === "someone" && owner.ownerName}{placed ? " · " : ""}{owner.ownerName}{/if}
                </span>
            </span>
            <span class="em-chevron"><IconChevronRight font-size="16" /></span>
        </button>
    {/each}
    {#if viewer.canEditMap}
        <p class="em-note">{$LL.mapEditor.edit.uploads.editorsNote()}</p>
    {/if}
</div>
{#if canUpload}
    <button type="button" class="em-add" on:click={() => dispatch("add")}>
        <IconCloudUpload font-size="16" />{$LL.mapEditor.edit.objects.addYourOwn()}
    </button>
{/if}

<style>
    .em-search {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: none;
        height: 40px;
        padding: 0 14px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        color: rgba(244, 242, 250, 0.5);
    }
    .em-search input {
        flex: 1;
        min-width: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 14px;
        color: #fff;
        outline: none;
    }
    .em-search input:focus {
        box-shadow: none;
    }
    .em-search:focus-within {
        box-shadow: inset 0 0 0 1px rgba(196, 181, 253, 0.7);
    }
    .em-list {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        scrollbar-width: thin;
    }
    .em-item {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        margin: 0;
        padding: 8px 0;
        border: 0;
        border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .em-pic {
        display: grid;
        place-items: center;
        flex: none;
        width: 48px;
        height: 48px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.05);
        overflow: hidden;
    }
    .em-pic :global(.em-item-img) {
        max-width: 80%;
        max-height: 80%;
        object-fit: contain;
    }
    .em-text {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
    }
    .em-name {
        overflow: hidden;
        font-size: 14px;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .em-sub,
    .em-note {
        font-size: 12px;
        color: rgba(244, 242, 250, 0.6);
    }
    .em-note {
        margin: 10px 0;
    }
    .em-chevron {
        flex: none;
        color: rgba(244, 242, 250, 0.5);
    }
    :global([dir="rtl"]) .em-chevron {
        transform: scaleX(-1);
    }
    .em-add {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        flex: none;
        height: 40px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
</style>
