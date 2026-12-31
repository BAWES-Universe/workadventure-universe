<script lang="ts">
    import { categoryIcon } from "./categories";
    import type { Shelf } from "./api";
    import { IconCheck } from "@wa-icons";

    export let categories: Shelf[];
    export let language: "en" | "ar";
    /** Set where a category is chosen rather than opened: each tile then says whether it is the chosen one. */
    export let picked: string | null | undefined = undefined;
    export let disabled = false;
    export let onPick: (category: Shelf) => void;
</script>

<div class="categories">
    {#each categories as category (category.id)}
        <button
            type="button"
            data-testid="category-{category.slug}"
            aria-pressed={picked === undefined ? undefined : picked === category.id}
            {disabled}
            on:click={() => onPick(category)}
        >
            <svelte:component this={categoryIcon(category.slug)} font-size="20" />
            <span>{category.label[language]}</span>
            {#if picked === category.id}<IconCheck font-size="17" />{/if}
        </button>
    {/each}
</div>

<style>
    .categories {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
    }
    .categories button {
        display: flex;
        align-items: center;
        gap: 9px;
        min-width: 0;
        min-height: 48px;
        margin: 0;
        padding: 8px 11px;
        text-align: start;
        font: 600 13.5px/1.25 Inter, system-ui, sans-serif;
        color: #fff;
        background: #ffffff0e;
        border: 1px solid #ffffff20;
        border-radius: 14px;
        cursor: pointer;
    }
    .categories button:hover:enabled {
        background: #41345c;
    }
    .categories button:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    .categories button:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .categories button > :global(svg) {
        flex: none;
        color: #c9b6ff;
    }
    .categories span {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .categories button[aria-pressed="true"] {
        background: #4b2a86;
        border-color: #a984ff;
    }
    .categories button[aria-pressed="true"] > :global(svg) {
        color: #fff;
    }
</style>
