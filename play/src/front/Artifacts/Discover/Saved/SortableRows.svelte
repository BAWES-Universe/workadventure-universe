<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import type { PreviewItem } from "../../cardPreview";
    import Cover from "../Cover.svelte";
    import type { Format } from "../api";

    /* A list put in order by dragging a row's handle (or the arrow keys on it), with a button to take a row out. */
    // A row with no item (a collection, or work that is no longer there) has no picture
    type Row = { key: string; title: string; sub?: string; format?: Format; item?: PreviewItem };
    export let rows: Row[];
    export let disabled = false;
    export let move: (from: number, to: number) => void;
    export let remove: ((index: number) => void) | undefined = undefined;

    $: w = savedWords($locale);
    let moved = "";
    let lifted: string | undefined;
    let list: HTMLElement;

    function shift(from: number, to: number) {
        if (from < 0 || to < 0 || to >= rows.length || to === from) return;
        const title = rows[from].title;
        moved = w.movedTo
            .replace("{title}", () => title)
            .replace("{n}", (to + 1).toLocaleString($locale))
            .replace("{total}", rows.length.toLocaleString($locale));
        move(from, to);
    }
    const at = (key: string) => rows.findIndex((row) => row.key === key);
    async function moveByKey(event: KeyboardEvent, key: string) {
        const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const handle = event.currentTarget as HTMLElement;
        shift(at(key), at(key) + step);
        // The handle moved with its row: the keyboard stays on it
        await tick();
        handle.focus();
    }
    function lift(event: PointerEvent, key: string) {
        if (event.button > 0) return;
        const handle = event.currentTarget as HTMLElement;
        handle.setPointerCapture?.(event.pointerId);
        lifted = key;
    }
    function drag(event: PointerEvent, key: string) {
        if (lifted !== key) return;
        const places = Array.from(list.children, (child) => {
            const box = child.getBoundingClientRect();
            return box.top + box.height / 2;
        });
        // The row lands after every other row whose middle the pointer has passed
        const from = at(key);
        shift(from, places.filter((middle, i) => i !== from && event.clientY > middle).length);
    }
    const drop = () => (lifted = undefined);
</script>

<ul bind:this={list}>
    {#each rows as row, index (row.key)}
        <li class:lifted={lifted === row.key}>
            {#if remove}
                <button
                    type="button"
                    class="out"
                    data-testid="editRemove"
                    {disabled}
                    aria-label={w.removeTitle.replace("{title}", () => row.title)}
                    on:click={() => remove?.(index)}><span aria-hidden="true" /></button
                >
            {/if}
            {#if row.item && row.format}
                <span class="thumb">
                    <Cover passive compact item={row.item} format={row.format} />
                </span>
            {/if}
            <span class="words">
                <strong><bdi>{row.title}</bdi></strong>
                {#if row.sub}<small><bdi>{row.sub}</bdi></small>{/if}
            </span>
            <button
                type="button"
                class="handle"
                data-testid="editDrag"
                {disabled}
                aria-label={w.dragToMove.replace("{title}", () => row.title)}
                on:keydown={(event) => moveByKey(event, row.key)}
                on:pointerdown={(event) => lift(event, row.key)}
                on:pointermove={(event) => drag(event, row.key)}
                on:pointerup={drop}
                on:pointercancel={drop}><span aria-hidden="true" /></button
            >
        </li>
    {/each}
</ul>
<p class="sr" aria-live="polite">{moved}</p>

<style>
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    li {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 0;
        border-bottom: 1px solid #ffffff14;
    }
    li.lifted {
        background: #ffffff12;
        border-radius: 12px;
    }
    .thumb {
        flex: none;
        width: 60px;
    }
    .words {
        display: grid;
        flex: 1;
        min-width: 0;
    }
    .words strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 15px;
        font-weight: 650;
    }
    .out,
    .handle {
        flex: none;
        display: grid;
        place-items: center;
        width: 32px;
        min-height: 44px;
        padding: 0 !important;
        background: none !important;
        border: 0 !important;
    }
    .out span {
        display: grid;
        place-items: center;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: #e5484d;
    }
    .out span::after {
        content: "";
        width: 11px;
        height: 2px;
        background: #fff;
    }
    .handle {
        cursor: grab !important;
        touch-action: none !important;
    }
    .handle span {
        width: 18px;
        height: 10px;
        border-block: 2px solid #ffffff80;
    }
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
</style>
