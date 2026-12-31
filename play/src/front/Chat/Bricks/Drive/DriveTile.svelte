<script lang="ts">
    // A file, Page or folder of the Drive as a tile: its real look, its name and where it came from
    import { createEventDispatcher } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import FilePreview from "../../../FileViewer/FilePreview.svelte";
    import { detailsOf, reasonLabel, type Preview } from "../../../FileViewer/preview/preview";
    import { IconDots, IconFolder, IconFile } from "@wa-icons";

    export let name: string;
    export let line: string;
    export let type: "file" | "page" | "folder" = "file";
    export let href: string | undefined = undefined;
    export let sizeBytes: number | null = null;
    export let result: { botId: string; id: string } | undefined = undefined;
    export let driveId: string | undefined = undefined;
    let face: FilePreview | undefined;
    let preview: Preview | undefined;
    export let testId = "driveTile";
    /** What can be done with it besides opening it; without any there is no menu. */
    export let actions: { id: string; label: string; testId: string; run: () => void; danger?: boolean }[] = [];

    const open = createEventDispatcher<{ open: void }>();
    let menu = false;
</script>

<div class="drv-tile" data-testid={testId}>
    <button
        type="button"
        class="drv-tap drv-face"
        aria-label={name}
        on:click={() => {
            if (!face?.loadLarge()) open("open");
        }}
    >
        <span class="drv-shot"
            >{#if type === "file" && !href && !result}
                <span class="px-2 text-center text-xs text-white/80">{reasonLabel("unknown", $locale)}</span>
            {:else if type === "file"}
                <FilePreview
                    bind:this={face}
                    {name}
                    {href}
                    {sizeBytes}
                    {driveId}
                    {result}
                    on:ready={(event) => (preview = event.detail)}
                />
            {:else if type === "folder"}<IconFolder font-size="34" />{:else}<IconFile font-size="34" />{/if}</span
        >
    </button>
    <div class="drv-under">
        <button type="button" class="drv-tap drv-words" on:click={() => open("open")}>
            <span class="drv-t" dir="auto">{name}</span>
            <span class="drv-u">{type === "file" ? detailsOf(name, preview, $locale) + " · " : ""}{line}</span>
        </button>
        {#if actions.length > 0}
            <button
                type="button"
                class="drv-tap drv-dots"
                aria-label={$LL.chat.drive.more({ name })}
                aria-expanded={menu}
                data-testid="driveTileMore"
                on:click={() => (menu = !menu)}
            >
                <IconDots font-size="18" />
            </button>
        {/if}
    </div>
    {#if menu}
        <div class="drv-acts">
            {#each actions as action (action.id)}
                <button
                    type="button"
                    class="drv-btn"
                    class:drv-bad={action.danger}
                    data-testid={action.testId}
                    on:click={() => {
                        menu = false;
                        action.run();
                    }}>{action.label}</button
                >
            {/each}
        </div>
    {/if}
</div>

<style>
    .drv-tile {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
    }
    .drv-tap {
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        color: inherit;
        text-align: start;
        cursor: pointer;
    }
    .drv-face {
        display: block;
        width: 100%;
    }
    .drv-shot {
        aspect-ratio: 5/3;
        display: grid;
        place-items: center;
        background: #211e30;
        overflow: hidden;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 14px;
    }
    .drv-under {
        display: flex;
        align-items: flex-start;
        gap: 4px;
    }
    .drv-words {
        display: flex;
        flex: 1;
        min-width: 0;
        flex-direction: column;
    }
    .drv-words .drv-t {
        font-size: 14px;
    }
    .drv-dots {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        border-radius: 999px;
    }
    .drv-acts {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }
</style>
