<script lang="ts">
    import { renderMarkdown } from "../../FileViewer/textFiles";
    import DocumentText from "../DocumentText.svelte";

    export let kind: string;
    export let url: string | null;
    export let content: string | null;
    export let title: string;
    export let frameTitle: string;
    $: html = kind === "markdown" && content !== null ? renderMarkdown(content, { keepLineBreaks: true }) : "";
</script>

{#if kind === "markdown"}
    <DocumentText {html} ready={content !== null} testid="teamCopyDocument" />
{:else if url && kind === "svg"}
    <!-- A picture cannot run anything, whatever the drawing holds. -->
    <img class="drawing" src={url} alt={title} referrerpolicy="no-referrer" />
{:else if url}
    <!-- The same locked box as any artifact: no origin of its own and no way into the game -->
    <iframe
        title={frameTitle}
        src={url}
        sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
        referrerpolicy="no-referrer"
        allow=""
        data-testid="teamCopyFrame"
    />
{/if}

<style>
    iframe {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        background: #0a0814;
    }
    .drawing {
        display: block;
        max-width: 100%;
        max-height: 100%;
        margin: 0 auto;
        padding: 12px;
        box-sizing: border-box;
    }
</style>
