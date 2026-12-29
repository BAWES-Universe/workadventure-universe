<script lang="ts">
    import { coloredCodeBlocks } from "../FileViewer/codeHighlight";

    /** The page a markdown document draws into (renderMarkdown's HTML), or what the slot shows until there is text. */
    export let html: string;
    export let ready: boolean;
    export let testid = "artifactDocument";
    /** The drawn document, for whoever measures it. */
    export let element: HTMLDivElement | undefined = undefined;
</script>

<div class="document code-colors" data-testid={testid} bind:this={element} use:coloredCodeBlocks={html}>
    {#if ready}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        {@html html}
    {:else}
        <slot />
    {/if}
</div>

<style>
    .document {
        padding: 16px;
        font-size: 15px;
        line-height: 1.55;
        overflow-wrap: anywhere;
    }
    /* The game's own heading styles are big and capital; a document reads like a document. */
    .document :global(h1),
    .document :global(h2),
    .document :global(h3),
    .document :global(h4) {
        margin: 1.2em 0 0.4em;
        font-family: inherit;
        font-weight: 700;
        line-height: 1.25;
        text-transform: none;
        letter-spacing: 0;
    }
    .document :global(h1) {
        font-size: 24px;
    }
    .document :global(h2) {
        font-size: 20px;
    }
    .document :global(h3),
    .document :global(h4) {
        font-size: 16px;
    }
    .document :global(:first-child) {
        margin-top: 0;
    }
    .document :global(p),
    .document :global(ul),
    .document :global(ol),
    .document :global(blockquote),
    .document :global(pre) {
        margin: 0 0 0.8em;
    }
    .document :global(pre) {
        padding: 10px 12px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.06);
        overflow: auto;
    }
    .document :global(code) {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 13px;
    }
    .document :global(a) {
        color: #c4b5fd;
    }
    /*
     * A table: the document's "break anywhere" rule would shrink every column to one letter and make each row thousands of
     * pixels tall, so a cell keeps to one line and a table wider than the window scrolls sideways inside the document. The
     * page's own table style (outer space, stretched rows, centred headings) never applies.
     */
    .document :global(table) {
        display: block;
        max-width: 100%;
        height: auto;
        margin: 0 0 0.8em;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        border: 0;
        border-radius: 0;
        border-collapse: collapse;
        font-size: 13px;
    }
    .document :global(th),
    .document :global(td) {
        height: auto;
        padding: 5px 10px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        text-align: left;
        text-transform: none;
        letter-spacing: normal;
        vertical-align: top;
        white-space: nowrap;
        overflow-wrap: normal;
        word-break: normal;
    }
    .document :global(th) {
        background: rgba(255, 255, 255, 0.08);
        font-weight: 700;
    }
</style>
