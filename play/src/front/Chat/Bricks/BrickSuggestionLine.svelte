<script lang="ts">
    import { onMount } from "svelte";
    import { openModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import type { BrickSuggestion } from "./BrickSuggestion";
    import {
        cancelledSuggestions,
        isCancelled,
        openOnce,
        readSuggestion,
        suggestionStates,
    } from "./BrickSuggestionStore";
    import BrickSuggestionSheet from "./BrickSuggestionSheet.svelte";
    import { IconCheck } from "@wa-icons";

    /**
     * Under a Brick's answer that drafted a suggestion (approved item 39). Until it is sent it says so and opens the sheet; once sent it
     * reads "Sent to the Universe team · See what was sent". A suggestion that just arrived opens its sheet by itself, once.
     */
    export let suggestion: BrickSuggestion;
    export let messageAt: number | null;

    /** An answer this recent just arrived in front of them. */
    const JUST_NOW_MS = 30_000;

    $: state = $suggestionStates.get(suggestion.token)?.state;
    $: cancelled = isCancelled($cancelledSuggestions, suggestion.token);

    const open = () => openModal(BrickSuggestionSheet, { suggestion });

    onMount(() => {
        void readSuggestion(suggestion.token).then((status) => {
            if (
                status?.state === "unsent" &&
                !cancelled &&
                messageAt !== null &&
                Date.now() - messageAt < JUST_NOW_MS &&
                openOnce(suggestion.token)
            )
                open();
        });
    });
</script>

<div class="bsl" data-testid="brickSuggestionLine">
    {#if state === "taken_back"}
        <span>{$LL.chat.brick.report.takenBack()}</span>
    {:else if state === "sent"}
        <IconCheck font-size="14" aria-hidden="true" />
        <span>{$LL.chat.brick.report.sent()}</span>
        <span aria-hidden="true">·</span>
        <button type="button" data-testid="brickSuggestionOpen" on:click={open}
            >{$LL.chat.brick.report.seeWhat()}</button
        >
    {:else}
        <span>{$LL.chat.brick.suggestion.notSent()}</span>
        <span aria-hidden="true">·</span>
        <button type="button" data-testid="brickSuggestionOpen" on:click={open}
            >{$LL.chat.brick.suggestion.check()}</button
        >
    {/if}
</div>

<style>
    .bsl {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-block: 0 8px;
        margin-inline: 52px 16px;
        font-size: 12px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    button {
        min-height: 32px;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        font-weight: 600;
        color: #9db0ff;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
        border-radius: 4px;
    }
    @media (pointer: coarse) {
        button {
            min-height: 44px;
        }
    }
</style>
