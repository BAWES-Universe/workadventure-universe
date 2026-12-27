<script lang="ts">
    import { onMount } from "svelte";
    import { universeEmojis } from "./customEmoji";

    export let anchor: HTMLElement;
    export let picture: string;
    export let name: string;
    export let universeId: string | undefined;
    export let onClose: () => void;

    // Named only to a member of that universe
    $: universeName = $universeEmojis?.memberOf?.find((universe) => universe.id === universeId)?.name;

    const GAP = 8;
    let card: HTMLDivElement;
    let left = 0;
    let top = 0;

    // Above the emoji, or below it when there is no room above; always inside the screen
    function place() {
        const at = anchor.getBoundingClientRect();
        const { offsetWidth: width, offsetHeight: height } = card;
        left = Math.max(GAP, Math.min(at.left + at.width / 2 - width / 2, window.innerWidth - width - GAP));
        top = at.top - height - GAP >= GAP ? at.top - height - GAP : at.bottom + GAP;
    }

    // A tap on the emoji itself is left to it: it closes the card there
    function onPointerDown(event: Event) {
        const on = event.target;
        if (on instanceof Node && (on === anchor || card.contains(on))) return;
        onClose();
    }

    function onKeyDown(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
    }

    onMount(() => {
        place();
        window.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("keydown", onKeyDown, true);
        // The emoji moves away from under the card
        window.addEventListener("scroll", onClose, true);
        window.addEventListener("resize", onClose);
        return () => {
            window.removeEventListener("pointerdown", onPointerDown, true);
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("scroll", onClose, true);
            window.removeEventListener("resize", onClose);
        };
    });
</script>

<div
    bind:this={card}
    class="emoji-card"
    style="left: {left}px; top: {top}px"
    role="dialog"
    aria-label={name}
    data-testid="emojiCard"
>
    <img src={picture} alt="" />
    <div class="words">
        <div class="name" dir="ltr">{name}</div>
        {#if universeName}<div class="universe" dir="auto">{universeName}</div>{/if}
    </div>
</div>

<style>
    .emoji-card {
        position: fixed;
        z-index: 2000;
        display: flex;
        align-items: center;
        gap: 12px;
        box-sizing: border-box;
        min-width: 180px;
        max-width: min(280px, calc(100vw - 16px));
        padding: 12px 16px 12px 12px;
        color: #fff;
        background: #1b1826;
        border: 1px solid rgb(255 255 255 / 0.12);
        border-radius: 16px;
        box-shadow: 0 12px 32px rgb(0 0 0 / 0.55);
        pointer-events: auto;
    }
    img {
        flex: none;
        width: 56px;
        height: 56px;
        object-fit: contain;
    }
    .words {
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .name {
        font-size: 15px;
        font-weight: 700;
    }
    .universe {
        margin-top: 2px;
        font-size: 13px;
        opacity: 0.65;
    }
</style>
