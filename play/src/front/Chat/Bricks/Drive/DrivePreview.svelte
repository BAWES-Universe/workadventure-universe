<script lang="ts">
    // One tile's picture of a file, a Page or a folder (approved item 28: real previews)
    import { onMount } from "svelte";
    import { canReadPreview, loadPreview, previewKind, type Drawn, type PreviewKind } from "./drivePreview";
    import { IconCode, IconFile, IconPhoto, IconPlayerPlayFilled, IconFolder } from "@wa-icons";

    export let name: string;
    export let type: "file" | "page" | "folder" = "file";
    export let href: string | undefined = undefined;
    export let sizeBytes: number | null = null;

    let kind: PreviewKind;
    $: kind = type === "file" ? previewKind(name) : type === "page" ? "document" : "code";
    let drawn: Drawn | undefined;
    let broken = false;
    let box: HTMLElement | undefined;

    function read() {
        // Pictures are already read directly by the lazy image below.
        if (type !== "file" || !href || kind === "picture" || !canReadPreview(kind, sizeBytes)) return;
        loadPreview(kind, name, href)
            .then((found) => (drawn = found))
            .catch((error) => console.error(error));
    }

    onMount(() => {
        // Read only once the tile comes into view
        if (typeof IntersectionObserver === "undefined" || !box) {
            read();
            return undefined;
        }
        const watcher = new IntersectionObserver((entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            watcher.disconnect();
            read();
        });
        watcher.observe(box);
        return () => watcher.disconnect();
    });
</script>

<span class="dp {kind}" bind:this={box} data-testid="drivePreview" data-kind={kind} aria-hidden="true">
    {#if kind === "picture" && href && !broken && canReadPreview(kind, sizeBytes)}
        <img src={href} alt="" loading="lazy" draggable="false" on:error={() => (broken = true)} />
    {:else if kind === "video" && href && !broken}
        <video src="{href}#t=0.5" preload="metadata" muted playsinline on:error={() => (broken = true)} />
        <span class="dp-play"><IconPlayerPlayFilled font-size="18" /></span>
    {:else if drawn?.as === "page"}
        <img class="dp-top" src={drawn.url} alt="" draggable="false" />
    {:else if drawn?.as === "rows"}
        <span class="dp-sheet" dir="auto">
            {#each drawn.rows as row, index (index)}
                <span class="dp-row">
                    {#each row as cell, at (at)}<span>{cell}</span>{/each}
                </span>
            {/each}
        </span>
    {:else if drawn?.as === "lines"}
        <span class="dp-lines" class:mono={kind === "code"} dir="auto">{drawn.text}</span>
    {:else if type === "folder"}
        <span class="dp-mark"><IconCode font-size="36" /></span>
    {:else if kind === "picture" || kind === "video"}
        <span class="dp-mark"><IconPhoto font-size="32" /></span>
    {:else if kind === "other" || kind === "sound" || kind === "code"}
        <span class="dp-mark"><IconFile font-size="32" /></span>
    {:else if type === "page" || kind === "document" || kind === "pdf" || kind === "text" || kind === "sheet"}
        <!-- A drawn page stands in while (or when) the file's own cannot be shown -->
        <span class="dp-paper" class:sheet={kind === "sheet"}><i /><i /><i /><i /><i /></span>
    {:else}
        <span class="dp-mark"><IconFolder font-size="32" /></span>
    {/if}
</span>

<style>
    .dp {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        overflow: hidden;
        border-radius: inherit;
        background: #14121e;
    }
    .dp.pdf,
    .dp.document,
    .dp.text {
        background: #e6e1ee;
    }
    .dp.sheet {
        background: #eef7f1;
    }
    img,
    video {
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
    img.dp-top {
        width: 70%;
        height: 100%;
        object-position: top;
        padding-top: 8px;
        box-sizing: border-box;
    }
    .dp-play {
        position: absolute;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        border-radius: 50%;
        background: rgba(0, 0, 0, 0.55);
        color: #fff;
    }
    .dp-mark {
        color: #b9a6ff;
    }
    .dp-paper {
        display: flex;
        flex-direction: column;
        gap: 5px;
        width: 42%;
        height: 82%;
        margin-top: 8%;
        padding: 10px 8px;
        box-sizing: border-box;
        border-radius: 3px;
        background: #fff;
    }
    .dp-paper i {
        display: block;
        height: 3px;
        width: 100%;
        background: #cfc9dc;
    }
    .dp-paper i:first-child {
        height: 5px;
        width: 60%;
        background: #c2412d;
    }
    .dp-paper.sheet i:first-child {
        background: #1f9d63;
    }
    .dp-sheet {
        display: flex;
        flex-direction: column;
        align-self: flex-start;
        width: 100%;
        padding: 8px;
        box-sizing: border-box;
        color: #173d2a;
        font-size: 9px;
        line-height: 14px;
    }
    .dp-row {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        border-bottom: 1px solid #b8e2cb;
    }
    .dp-row span {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        padding: 0 3px;
    }
    .dp-row:first-child {
        font-weight: 700;
        border-bottom-color: #1f9d63;
    }
    .dp-lines {
        align-self: flex-start;
        width: 100%;
        max-height: 100%;
        padding: 8px 10px;
        box-sizing: border-box;
        overflow: hidden;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 8.5px;
        line-height: 12px;
        color: #2a2438;
    }
    .dp-lines.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #c9bfff;
    }
</style>
