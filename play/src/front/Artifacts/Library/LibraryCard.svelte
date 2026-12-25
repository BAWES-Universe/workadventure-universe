<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import StillWoka from "../../Components/Home/StillWoka.svelte";
    import type { LibraryItem } from "./api";
    import { isNew } from "./state";
    import LibraryCover from "./LibraryCover.svelte";
    import TeamBadge from "./TeamBadge.svelte";
    import { IconDots } from "@wa-icons";

    /** One team copy as a picture: opened by a tap, with its menu in the corner. */
    export let item: LibraryItem;
    /** Its place in "Start here", in the person's own digits. */
    export let place: string | undefined = undefined;
    export let words: { more: string; newForYou: string };
    /** Changes when a copy was opened here, so its "new" mark goes. */
    export let seenTick = 0;

    const dispatch = createEventDispatcher<{ open: undefined; menu: MouseEvent }>();
</script>

<article class="lib-card">
    <button type="button" class="face" data-testid="libraryCard" on:click={() => dispatch("open")}>
        <LibraryCover title={item.title} kind={item.kind} />
        <span class="name" dir="auto">{item.title}</span>
        <span class="by">
            {#if item.addedByWoka?.length}
                <span class="author"><StillWoka layers={item.addedByWoka} scale={0.75} /></span>
            {:else}
                <TeamBadge name={item.addedByName} round size={18} />
            {/if}
            <bdi>{item.addedByName}</bdi>
        </span>
        {#if seenTick >= 0 && isNew(item)}<span class="new" title={words.newForYou}>{$LL.home.space.newThing()}</span
            >{/if}
    </button>
    {#if place}<span class="num" aria-hidden="true">{place}</span>{/if}
    <button
        type="button"
        class="dots"
        data-testid="libraryMore"
        aria-label="{words.more}: {item.title}"
        on:click={(event) => dispatch("menu", event)}><IconDots font-size="16" /></button
    >
</article>

<style>
    button {
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    .lib-card {
        position: relative;
        min-width: 0;
    }
    .face {
        display: flex;
        flex-direction: column;
        gap: 3px;
        width: 100%;
    }
    .name {
        margin-top: 4px;
        font-size: 13.5px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .by {
        display: flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        color: #ffffffa6;
    }
    .by bdi {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .author {
        flex: none;
        margin: -4px 0;
    }
    .new {
        position: absolute;
        top: 8px;
        inset-inline-end: 42px;
        padding: 2px 8px;
        border-radius: 999px;
        background: #ffd54a;
        color: #2a1c02;
        font-size: 11px;
        font-weight: 700;
        line-height: 1.4;
    }
    .num {
        position: absolute;
        top: -6px;
        inset-inline-start: -6px;
        width: 20px;
        height: 20px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        background: #fff;
        color: #1d1a24;
        font-weight: 800;
        font-size: 11px;
    }
    .dots {
        position: absolute;
        top: 6px;
        inset-inline-end: 6px;
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        background: #0a0814bf;
        border: 1px solid #ffffff33;
    }
</style>
