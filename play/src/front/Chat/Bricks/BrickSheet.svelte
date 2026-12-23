<script lang="ts">
    import { fly } from "svelte/transition";
    import { closeModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import { keepFocusInside } from "./keepFocusInside";
    import { IconX } from "@wa-icons";
    import "./BrickGroups.css";

    /** A bottom sheet on a phone and a card on a computer, with a title and a way out. */
    export let title: string;
    export let testId: string;
    export let onClose: () => void = closeModal;
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
<div class="bs-scrim" on:click|self={onClose}>
    <div
        class="bs u-surface"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        use:keepFocusInside={onClose}
        transition:fly={{ y: 16, duration: 200 }}
    >
        <button
            type="button"
            class="u-close absolute top-2 end-2"
            aria-label={$LL.chat.brick.report.close()}
            on:click={onClose}
        >
            <IconX font-size="20" />
        </button>
        <h2 class="bs-title">{title}</h2>
        <slot />
    </div>
</div>

<style>
    .bs-scrim {
        position: fixed;
        inset: 0;
        z-index: 2001;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(0, 0, 0, 0.5);
        pointer-events: auto;
    }
    .bs {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-sizing: border-box;
        width: 100%;
        max-width: 428px;
        max-height: 100%;
        padding: 20px;
        overflow-y: auto;
        border-radius: 20px;
        color: #fff;
        text-align: start;
    }
    @media (max-width: 640px) {
        .bs-scrim {
            align-items: flex-end;
            padding: 0;
        }
        .bs {
            max-width: none;
            padding-bottom: calc(20px + env(safe-area-inset-bottom));
            border-radius: 20px 20px 0 0;
        }
    }
    .bs-title {
        margin: 0;
        padding-inline-end: 40px;
        font-size: 1.25rem;
        font-weight: 800;
        line-height: 1.2;
        text-transform: none;
        letter-spacing: normal;
    }
</style>
