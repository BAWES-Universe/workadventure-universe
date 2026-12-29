<script lang="ts">
    import AppBadge from "./AppBadge.svelte";
    import AppLogo from "./AppLogo.svelte";
    import { IconChevronRight } from "@wa-icons";

    /**
     * One App in a list: its logo, its name, one line under it, a badge for how it connects (or where it stands) and an arrow.
     * The whole row is one button that opens the App.
     */
    export let name: string;
    export let logo: string | null = null;
    export let hint: string | undefined = undefined;
    export let warn = false;
    export let badge:
        | { label: string; tone: "plain" | "ok" | "key" | "none" | "muted" | "asked" | "warn" }
        | undefined = undefined;
    export let onTap: () => void;
    export let testId = "appsRow";
</script>

<button type="button" class="lr" data-testid={testId} on:click={onTap}>
    <AppLogo {name} {logo} />
    <span class="lr-tx">
        <span class="lr-t">{name}</span>
        {#if hint}<span class="lr-m" class:warn>{hint}</span>{/if}
    </span>
    {#if badge}<AppBadge label={badge.label} tone={badge.tone} testId="appBadge" />{/if}
    <span class="lr-chev"><IconChevronRight font-size="18" /></span>
</button>

<style>
    .lr {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 50px;
        margin: 0;
        padding: 6px 4px 6px 8px;
        border: 0;
        border-radius: 14px;
        background: transparent;
        box-sizing: border-box;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    @media (hover: hover) {
        .lr:hover {
            background: rgba(255, 255, 255, 0.05);
        }
    }
    .lr:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .lr-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .lr-t {
        font-size: 15px;
        font-weight: 500;
        overflow-wrap: anywhere;
    }
    .lr-m {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.6);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .lr-m.warn {
        color: #f5c451;
        white-space: normal;
    }
    .lr-chev {
        display: grid;
        place-items: center;
        flex: none;
        color: rgba(244, 242, 250, 0.64);
    }
    :global([dir="rtl"]) .lr-chev {
        transform: scaleX(-1);
    }
</style>
