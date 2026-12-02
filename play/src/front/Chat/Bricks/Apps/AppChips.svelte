<script lang="ts">
    import type { Chip } from "./Directory";
    import { formatCount } from "./Directory";

    /**
     * The chips over the list: All, Popular and each group. One scrolling row with a fade at its end on a narrow screen, wrapped on
     * a wide one. One is picked at a time.
     */
    export let chips: Chip[];
    export let selected: string;
    export let label: string;
    export let nameOf: (chip: Chip) => string;
    export let onPick: (key: string) => void;
</script>

<div class="ch" role="radiogroup" aria-label={label} data-testid="appsChips">
    {#each chips as chip (chip.key)}
        <button
            type="button"
            role="radio"
            aria-checked={chip.key === selected}
            class="chip"
            class:sel={chip.key === selected}
            data-testid="appsChip"
            data-chip={chip.key}
            on:click={() => onPick(chip.key)}
            >{nameOf(chip)}{#if chip.count !== null}<b>{formatCount(chip.count)}</b>{/if}</button
        >
    {/each}
</div>

<style>
    .ch {
        display: flex;
        flex-wrap: nowrap;
        gap: 6px;
        margin: 0 2px 4px;
        padding: 2px 0;
        overflow-x: auto;
        scrollbar-width: none;
        -webkit-mask-image: linear-gradient(90deg, #000 88%, transparent);
        mask-image: linear-gradient(90deg, #000 88%, transparent);
    }
    .ch::-webkit-scrollbar {
        display: none;
    }
    @container (min-width: 640px) {
        .ch {
            flex-wrap: wrap;
            overflow: visible;
            -webkit-mask-image: none;
            mask-image: none;
        }
    }
    .chip {
        flex: none;
        min-height: 34px;
        margin: 0;
        padding: 7px 11px;
        border: 0;
        border-radius: 999px;
        background: #211e2b;
        font: inherit;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.8);
        white-space: nowrap;
        cursor: pointer;
    }
    .chip.sel {
        background: #4c35b5;
        color: #fff;
    }
    .chip:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 1px;
    }
    .chip b {
        margin-inline-start: 4px;
        font-weight: 500;
        opacity: 0.6;
    }
</style>
