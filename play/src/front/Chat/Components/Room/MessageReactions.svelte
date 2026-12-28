<script lang="ts">
    import { onDestroy } from "svelte";
    import type { ChatMessageReaction } from "../../Connection/ChatConnection";
    import Reaction from "./Reaction.svelte";
    export let reactions: ChatMessageReaction[];
    export let classes = "";

    let bar: HTMLDivElement;
    // Who reacted, shown above a chip held on a phone. It is drawn here, outside the scrolling row, which would clip it.
    let who: { text: string; picture?: { url: string; alt: string }; left: number } | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    function showWho(
        event: CustomEvent<{
            text: string;
            chip: HTMLElement;
            picture?: { url: string; alt: string };
            whileHovered: boolean;
        }>
    ) {
        const { text, chip, picture, whileHovered } = event.detail;
        const left = chip.getBoundingClientRect().left - bar.getBoundingClientRect().left;
        who = { text, picture, left: Math.max(0, left) };
        clearTimeout(hideTimer);
        // Under a mouse it stays until the mouse leaves; after a finger it goes by itself
        if (!whileHovered) hideTimer = setTimeout(hideWho, 2500);
    }

    function hideWho() {
        clearTimeout(hideTimer);
        who = undefined;
    }

    onDestroy(() => clearTimeout(hideTimer));
</script>

<div bind:this={bar} class="reactions-bar empty:hidden absolute -bottom-4 {classes}">
    <!-- Many reactions on a short message scroll sideways instead of running over the messages around it. A finger on
         the row scrolls it rather than starting a press-and-hold or a swipe on the message. -->
    <div class="reactions-row flex flex-row flex-nowrap gap-1" on:scroll={hideWho} on:pointerdown|stopPropagation>
        {#each reactions as reaction (reaction.key)}
            <Reaction {reaction} on:showWho={showWho} on:hideWho={hideWho} />
        {/each}
    </div>
    {#if who}
        <span class="who" class:with-picture={who.picture} style="left: {who.left}px" role="status">
            {#if who.picture}<img src={who.picture.url} alt={who.picture.alt} />{/if}
            <span>{who.text}</span>
        </span>
    {/if}
</div>

<style lang="scss">
    .reactions-bar {
        max-width: calc(100% + 15px);
    }

    .reactions-row {
        overflow-x: auto;
        overflow-y: hidden;
        overscroll-behavior-x: contain;
        // Room for the chips' pop-in and hover border, which the hidden vertical overflow would otherwise cut.
        padding: 4px;
        margin: -4px;
        scrollbar-width: none;
        -ms-overflow-style: none;

        &::-webkit-scrollbar {
            display: none;
        }
    }

    .who {
        position: absolute;
        bottom: calc(100% + 6px);
        z-index: 10;
        width: max-content;
        max-width: 220px;
        padding: 6px 10px;
        border-radius: 8px;
        font-size: 12px;
        color: #fff;
        background: #000;
        white-space: normal;
    }

    .who.with-picture {
        display: flex;
        align-items: center;
        gap: 10px;
        max-width: 260px;
        padding: 8px 12px 8px 8px;

        img {
            flex: none;
            width: 40px;
            height: 40px;
            object-fit: contain;
        }
    }
</style>
