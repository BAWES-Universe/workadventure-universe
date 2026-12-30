<script lang="ts">
    // One line of the Skills screens: a small picture, two lines, and what sits at the end (a switch, a chevron, a button).
    import type { ComponentType } from "svelte";

    export let icon: ComponentType;
    export let title: string;
    export let line: string;
    export let tone: "plain" | "good" | "care" = "plain";
    /** A tap on the picture and the words; without it they are only shown. */
    export let onOpen: (() => void) | undefined = undefined;
    export let testId: string | undefined = undefined;
</script>

<div class="skr" data-testid={testId}>
    <svelte:element
        this={onOpen ? "button" : "div"}
        type={onOpen ? "button" : undefined}
        role={onOpen ? "button" : undefined}
        class="skr-open"
        on:click={() => onOpen?.()}
    >
        <span class="skr-disc" class:good={tone === "good"} class:care={tone === "care"}>
            <svelte:component this={icon} font-size="21" />
        </span>
        <span class="skr-tx">
            <span class="skr-t">{title}</span>
            <span class="skr-u">{line}</span>
        </span>
    </svelte:element>
    <slot />
</div>

<style>
    .skr {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 0 4px;
    }
    .skr + :global(.skr) {
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .skr-open {
        display: flex;
        align-items: center;
        gap: 12px;
        flex: 1;
        min-width: 0;
        margin: 0;
        padding: 11px 0;
        border: 0;
        background: transparent;
        color: #fff;
        font: inherit;
        text-align: start;
    }
    button.skr-open {
        cursor: pointer;
    }
    button.skr-open:focus-visible {
        outline: 2px solid #a78bfa;
        border-radius: 12px;
    }
    .skr-disc {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 12px;
        background: rgba(167, 139, 250, 0.14);
        color: #c4b5fd;
    }
    .skr-disc.good {
        color: #86efac;
    }
    .skr-disc.care {
        color: #fcd34d;
    }
    .skr-tx {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .skr-t {
        font-size: 15px;
        font-weight: 700;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }
    .skr-u {
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
