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

    let group: HTMLDivElement | undefined;
    // One chip is in the tab order (the picked one, or the first when none is): Tab leaves the group, the arrows move inside it
    $: stop = chips.some((chip) => chip.key === selected) ? selected : chips[0]?.key;

    /** The radio group's keys: arrows (the reading direction decides which one is "next"), Home and End; a move picks and focuses */
    function onKey(event: KeyboardEvent) {
        const keys = chips.map((chip) => chip.key);
        const at = keys.indexOf(stop ?? "");
        if (at < 0) return;
        const rtl = group ? getComputedStyle(group).direction === "rtl" : false;
        let to: number | undefined;
        if (event.key === "ArrowRight") to = at + (rtl ? -1 : 1);
        else if (event.key === "ArrowLeft") to = at + (rtl ? 1 : -1);
        else if (event.key === "ArrowDown") to = at + 1;
        else if (event.key === "ArrowUp") to = at - 1;
        else if (event.key === "Home") to = 0;
        else if (event.key === "End") to = keys.length - 1;
        if (to === undefined) return;
        event.preventDefault();
        // The ends wrap round, as a native radio group does
        const next = (to + keys.length) % keys.length;
        onPick(keys[next]);
        group?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
    }
</script>

<!-- svelte-ignore a11y-interactive-supports-focus -->
<div class="ch" role="radiogroup" aria-label={label} data-testid="appsChips" bind:this={group} on:keydown={onKey}>
    {#each chips as chip (chip.key)}
        <button
            type="button"
            role="radio"
            aria-checked={chip.key === selected}
            tabindex={chip.key === stop ? 0 : -1}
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
    /* Right to left, the row runs on to the left: that is the edge that fades */
    :global([dir="rtl"]) .ch {
        -webkit-mask-image: linear-gradient(270deg, #000 88%, transparent);
        mask-image: linear-gradient(270deg, #000 88%, transparent);
    }
    .ch::-webkit-scrollbar {
        display: none;
    }
    @container (min-width: 640px) {
        .ch,
        :global([dir="rtl"]) .ch {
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
