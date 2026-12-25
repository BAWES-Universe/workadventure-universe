<script lang="ts">
    import { onMount } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import { openModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import type { MemoryUpdated } from "./Brick";
    import { correctionList } from "./BrickCorrections";
    import BrickSavedSheet from "./BrickSavedSheet.svelte";
    import { IconBrain, IconChevronRight } from "@wa-icons";

    /**
     * "Memory updated" (universe-ux #135), one quiet line under the answer that kept something. Nothing to answer: a tap opens what
     * was saved, to use it for all their Bricks, change it or undo it. Once it is forgotten, here or anywhere, the line goes.
     */
    export let botId: string;
    export let saved: MemoryUpdated;
    export let deleted: Readable<boolean> = readable(false);

    const list = correctionList(botId);
    /** True once a list read after this line was drawn: only then does a missing one mean it is gone. */
    let read = false;

    $: gone = read && $list.state === "ready" && !$list.items.some((one) => one.id === saved.id);

    onMount(() => {
        list.load()
            .then(() => (read = true))
            .catch((error) => console.error(error));
    });

    function open() {
        openModal(BrickSavedSheet, { botId, saved });
    }
</script>

{#if !$deleted && !gone}
    <div class="mu">
        <button type="button" class="mu-line" data-testid="brickMemoryUpdated" on:click={open}>
            <IconBrain font-size="14" aria-hidden="true" />
            <span>{$LL.chat.brick.corrections.updated()}</span>
            <span class="mu-go" aria-hidden="true"><IconChevronRight font-size="14" /></span>
        </button>
    </div>
{/if}

<style>
    /* In line with the Brick's words */
    .mu {
        margin: 0 16px 8px 52px;
    }
    :global([dir="rtl"]) .mu {
        margin: 0 52px 8px 16px;
    }
    .mu-line {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 32px;
        margin: 0;
        padding: 0 2px;
        border: 0;
        background: none;
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        color: #b9a8ff;
        cursor: pointer;
    }
    .mu-go {
        display: inline-flex;
    }
    :global([dir="rtl"]) .mu-go {
        transform: scaleX(-1);
    }
    .mu-line:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
        border-radius: 4px;
    }
    @media (pointer: coarse) {
        .mu-line {
            min-height: 44px;
        }
    }
</style>
