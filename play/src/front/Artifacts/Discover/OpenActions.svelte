<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { savedWords } from "../../../i18n/savedGallery";
    import type { ArtifactChat } from "../ArtifactApi";
    import { getListedArtifact } from "./api";
    import Actions from "./Actions.svelte";
    import { openMaker } from "./Saved/navigation";
    import AddButton from "./Saved/AddButton.svelte";

    export let id: string;
    export let version: number;
    export let chat: ArtifactChat | undefined = undefined;
    $: detail = getListedArtifact(id);
</script>

<AddButton item={{ kind: "artifact", subjectId: id, version }} {chat} />
{#await detail then result}
    {#if result.item.version === version}
        {#if result.item.makerHandle}
            {@const handle = result.item.makerHandle}
            <button class="maker" type="button" on:click={() => openMaker(handle)}
                >{savedWords($locale).maker} · <bdi>{result.item.makerName || handle}</bdi></button
            >
        {/if}
        <Actions card={result.item} />
    {/if}
{:catch}
    <!-- The existing page and version controls still work if the listing is absent or offline. -->
{/await}

<style>
    .maker {
        font: inherit;
        color: #dac8ff;
        background: transparent;
        border: 0;
        cursor: pointer;
        padding: 8px;
        min-height: 42px;
        text-align: start;
    }
</style>
