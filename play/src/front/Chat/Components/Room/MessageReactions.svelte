<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import EmojiCard from "../../../Components/EmojiPicker/EmojiCard.svelte";
    import type { ChatMessageReaction } from "../../Connection/ChatConnection";
    import Reaction from "./Reaction.svelte";
    import { IconMoodSmile } from "@wa-icons";

    export let reactions: ChatMessageReaction[];
    export let classes = "";
    /** Beside the chips, on the side away from the message's edge. */
    export let mine = false;
    /** Opens the reaction picker; undefined where this message takes no new reaction. */
    export let onAddReaction: ((anchor: Element) => void) | undefined = undefined;

    interface Who {
        text: string;
        name: string;
        chip: HTMLElement;
        picture?: string;
        char?: string;
    }

    // Who reacted, shown over a chip that a mouse rests on or a finger holds. The card is on the page's body, outside
    // the scrolling row, which would clip it.
    let who: Who | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    function showWho(event: CustomEvent<Who & { whileHovered: boolean }>) {
        const { whileHovered, ...asked } = event.detail;
        who = asked;
        mark(true);
        clearTimeout(hideTimer);
        // Under a mouse it stays until the mouse leaves; after a finger it goes by itself
        if (!whileHovered) hideTimer = setTimeout(hideWho, 2500);
    }

    function hideWho() {
        clearTimeout(hideTimer);
        if (who) mark(false);
        who = undefined;
    }

    let bar: HTMLDivElement;

    // The message's quick bar makes way for the card
    function mark(shown: boolean) {
        bar?.closest("#message")?.toggleAttribute("data-emoji-card", shown);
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
    {#if onAddReaction}
        <button
            type="button"
            class="add-chip"
            class:mine
            aria-label={$LL.chat.messageActions.addReaction()}
            title={$LL.chat.messageActions.addReaction()}
            data-testid="addReactionChip"
            on:pointerdown|stopPropagation
            on:click|stopPropagation={(event) => onAddReaction?.(event.currentTarget)}
        >
            <IconMoodSmile font-size={15} />
        </button>
    {/if}
    {#if who}
        {#key who.chip}
            <EmojiCard
                anchor={who.chip}
                picture={who.picture}
                char={who.char}
                name={who.name}
                who={who.text}
                hint
                onClose={hideWho}
            />
        {/key}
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

    /* Outside the row, so that the chips never move under the mouse */
    .add-chip {
        position: absolute;
        top: 0;
        inset-inline-start: calc(100% + 4px);
        display: flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 24px;
        margin: 0;
        padding: 0;
        border-radius: 999px;
        color: rgb(255 255 255 / 0.8);
        background: #1f1c2f;
        border: 1px solid rgb(255 255 255 / 0.14);
        cursor: pointer;

        &.mine {
            inset-inline-start: auto;
            inset-inline-end: calc(100% + 4px);
        }
    }

    /* With a mouse it waits for the mouse to be on the message, or the keyboard to reach it */
    @media (hover: hover) {
        .add-chip {
            opacity: 0;
            pointer-events: none;
        }

        :global(#message:hover) .add-chip,
        .add-chip:focus-visible {
            opacity: 1;
            pointer-events: auto;
        }
    }
</style>
