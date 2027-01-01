<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import Cover from "../Cover.svelte";
    import { creditLine } from "../credit";
    import type { Collection, Entry } from "./api";
    import Face from "./Face.svelte";
    import Sheet from "./Sheet.svelte";
    import { IconEye } from "@wa-icons";

    export let collection: Collection;
    export let entry: Entry;
    export let busy: boolean;
    export let error: string | undefined = undefined;
    export let open: () => void;
    export let use: () => void;
    export let remove: () => void;
    export let close: () => void;

    $: w = savedWords($locale);
    $: heading = (entry.makerName ? w.changedBy : w.itemChanged)
        .replace("{name}", () => entry.makerName ?? "")
        .replace("{title}", () => entry.title);
    $: credit = creditLine(entry, $locale);
</script>

<Sheet label={entry.unavailable ? w.unavailable : heading} {close}>
    {#if entry.unavailable}
        <p>{w.unavailable}</p>
    {:else}
        <h2><bdi>{heading}</bdi></h2>
        <p class="hint">{w.hiddenUntil.replace("{collection}", () => collection.title)}</p>
        <div class="look">
            <Cover
                passive
                item={entry}
                format={entry.kind === "brick_template" ? entry.kind : entry.artifactKind ?? "page"}
            />
            <button type="button" class="pill try" data-testid="reviewOpen" disabled={busy} on:click={open}
                ><IconEye font-size="18" />{w.tryIt}</button
            >
        </div>
        {#if credit}<p class="by"><Face layers={entry.makerPicture} /><bdi>{credit}</bdi></p>{/if}
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if !entry.unavailable}
        <button type="button" class="pill primary" disabled={busy} on:click={use}>{w.useNew}</button>
    {/if}
    <button type="button" class="text-action danger-text" disabled={busy} on:click={remove}>{w.removeFrom}</button>
</Sheet>

<style>
    h2 {
        margin: 0;
    }
    .hint {
        color: #c2bed0;
    }
    .look {
        position: relative;
    }
    .try {
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        display: inline-flex;
        align-items: center;
        gap: 8px;
        white-space: nowrap;
        background: #0a0814dc;
    }
    .by {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .danger-text {
        color: #ff8d8d !important;
        min-height: 44px;
    }
</style>
