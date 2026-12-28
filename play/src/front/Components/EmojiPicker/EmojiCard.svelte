<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import PlaceKindIcon from "../Icons/PlaceKindIcon.svelte";
    import { IconChevronRight } from "@wa-icons";

    export let anchor: HTMLElement;
    /** A universe's own emoji is its picture, a standard one the character itself. */
    export let picture: string | undefined = undefined;
    export let char: string | undefined = undefined;
    export let name: string;
    /** Where the emoji is from, when that is known. */
    export let from: "standard" | "here" | "elsewhere" | undefined = undefined;
    /** Its universe's name, given only for a universe the person is a member of. */
    export let universeName: string | undefined = undefined;
    /** Opens that universe in Orbit; undefined for someone who can't open Orbit. */
    export let openUniverse: (() => void) | undefined = undefined;
    /** The small card under a resting mouse; the full one is what a click or a tap opens. */
    export let hint = false;
    /** Over a reaction: who reacted, after the name. */
    export let who: string | undefined = undefined;
    export let onClose: () => void;

    const GAP = 8;
    let card: HTMLDivElement;
    let left = 0;
    let top = 0;

    // The small card goes above the emoji. The full one opens beside it, on the side the words run to, or above it
    // where there is no room (a phone).
    function place() {
        const at = anchor.getBoundingClientRect();
        const { offsetWidth: width, offsetHeight: height } = card;
        const beside = document.documentElement.dir === "rtl" ? at.left - width - GAP : at.right + GAP;
        if (!hint && beside >= GAP && beside + width + GAP <= window.innerWidth) {
            left = beside;
            top = Math.max(GAP, Math.min(at.top + at.height / 2 - height / 2, window.innerHeight - height - GAP));
            return;
        }
        left = Math.max(GAP, Math.min(at.left + at.width / 2 - width / 2, window.innerWidth - width - GAP));
        top = at.top - height - GAP >= GAP ? at.top - height - GAP : at.bottom + GAP;
    }

    // On the page's body: inside the chat's panel, "fixed" would be fixed to the panel
    function onBody(node: HTMLElement) {
        document.body.appendChild(node);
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

    function open() {
        onClose();
        openUniverse?.();
    }

    onMount(() => {
        place();
        // The small card goes when the mouse leaves; the full one waits to be dismissed
        if (!hint) {
            window.addEventListener("pointerdown", onPointerDown, true);
            window.addEventListener("keydown", onKeyDown, true);
        }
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
    use:onBody
    class="emoji-card"
    class:hint
    style="left: {left}px; top: {top}px"
    role={who ? "status" : hint ? "tooltip" : "dialog"}
    aria-label={who ? undefined : name}
    data-testid={who ? "emojiWho" : hint ? "emojiHint" : "emojiCard"}
>
    <div class="top" class:raised={universeName && !hint}>
        {#if picture}
            <img src={picture} alt="" />
        {:else if char}
            <span class="char" aria-hidden="true">{char}</span>
        {/if}
        <div class="words">
            {#if who}
                <div class="who"><bdi class="who-name" dir="ltr">{name}</bdi> {who}</div>
            {:else}
                <div class="name"><bdi dir="ltr">{name}</bdi></div>
                {#if hint}
                    <div class="line">{$LL.chat.emojiCard.learnMore()}</div>
                {:else if from}
                    <div class="line">{$LL.chat.emojiCard[from]()}</div>
                {/if}
            {/if}
        </div>
    </div>
    {#if universeName && !hint}
        {#if openUniverse}
            <button
                type="button"
                class="universe"
                title={$LL.chat.emojiCard.openUniverse({ universe: universeName })}
                aria-label={$LL.chat.emojiCard.openUniverse({ universe: universeName })}
                on:click={open}
            >
                <span class="from">{$LL.chat.emojiCard.fromUniverse()}</span>
                <span class="universe-row">
                    <PlaceKindIcon kind="universe" size={26} />
                    <span class="universe-name" dir="auto">{universeName}</span>
                    <span class="go"><IconChevronRight font-size={18} /></span>
                </span>
            </button>
        {:else}
            <!-- A guest can't open Orbit: the universe is only named -->
            <div class="universe">
                <span class="from">{$LL.chat.emojiCard.fromUniverse()}</span>
                <span class="universe-row">
                    <PlaceKindIcon kind="universe" size={26} />
                    <span class="universe-name" dir="auto">{universeName}</span>
                </span>
            </div>
        {/if}
    {/if}
</div>

<style>
    .emoji-card {
        position: fixed;
        z-index: 2000;
        box-sizing: border-box;
        width: max-content;
        max-width: min(296px, calc(100vw - 16px));
        overflow: hidden;
        color: #fff;
        background: #1f1c2f;
        border-radius: 12px;
        box-shadow: 0 0 0 1px rgb(167 139 250 / 0.28), 0 18px 48px -12px rgb(0 0 0 / 0.75);
        overflow-wrap: anywhere;
        pointer-events: auto;
    }
    .hint {
        pointer-events: none;
    }
    .top {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 16px 12px 12px;
    }
    .raised {
        background: rgb(255 255 255 / 0.07);
    }
    img,
    .char {
        flex: none;
        width: 48px;
        height: 48px;
        object-fit: contain;
    }
    .char {
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 40px;
        line-height: 1;
    }
    .words {
        min-width: 0;
    }
    .name {
        font-size: 15px;
        line-height: 20px;
        font-weight: 700;
    }
    .line {
        margin-top: 1px;
        font-size: 13px;
        line-height: 18px;
        color: rgb(255 255 255 / 0.78);
    }
    .who {
        font-size: 14px;
        line-height: 20px;
    }
    .who-name {
        font-weight: 700;
    }
    /* A button for who can open Orbit, plain words for anyone else */
    .universe {
        display: block;
        width: 100%;
        margin: 0;
        padding: 10px 12px 12px;
        text-align: start;
        color: inherit;
        background: none;
        border: 0;
        border-radius: 0;
    }
    button.universe {
        cursor: pointer;
    }
    button.universe:hover,
    button.universe:focus-visible {
        background: rgb(167 139 250 / 0.12);
    }
    .from {
        display: block;
        font-size: 12px;
        line-height: 16px;
        color: rgb(255 255 255 / 0.65);
    }
    .universe-row {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 8px;
    }
    .universe-name {
        min-width: 0;
        font-size: 15px;
        font-weight: 700;
    }
    .go {
        margin-inline-start: auto;
        display: flex;
        color: rgb(255 255 255 / 0.6);
    }
    :global([dir="rtl"]) .go {
        transform: scaleX(-1);
    }
</style>
