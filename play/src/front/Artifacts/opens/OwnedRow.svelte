<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import ArtifactRow from "../../Chat/Components/Room/Details/ArtifactRow.svelte";
    import { summary, type Owned, type Selection } from "./opens";
    import { words } from "./words";
    import { IconEye } from "@wa-icons";

    export let artifact: Owned;
    export let inspect: (item: Selection) => void;

    let missing: Owned | undefined;
    $: opens = artifact !== missing ? summary(artifact) : undefined;
    $: copy = words($locale);
    $: text = opens ? copy.format(opens.opened, opens.capped) : "";
</script>

<div class="row">
    <div class="item"><ArtifactRow {artifact} showMaker /></div>
    {#if opens}
        <button
            type="button"
            dir={copy.dir}
            lang={copy.language}
            aria-label={copy.eye(artifact.title, text)}
            data-testid="artifactOpens"
            on:click={(event) =>
                inspect({ artifact, button: event.currentTarget, unavailable: () => (missing = artifact) })}
        >
            <span aria-hidden="true"><IconEye font-size="16" /></span>{text}
        </button>
    {/if}
</div>

<style>
    .row {
        display: flex;
        align-items: center;
    }
    .item {
        min-width: 0;
        flex: 1;
    }
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-width: 44px;
        min-height: 44px;
        max-width: 45%;
        margin: 0;
        padding: 6px 8px;
        font: inherit;
        font-size: 13px;
        overflow-wrap: anywhere;
        color: #fff;
        border: none;
        border-radius: 12px;
        background: transparent;
        cursor: pointer;
    }
    span {
        display: flex;
        color: #c4b5fd;
    }
    button:hover {
        background: #ffffff12;
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
    }
</style>
