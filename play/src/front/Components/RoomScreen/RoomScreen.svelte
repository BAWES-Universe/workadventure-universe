<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { Game } from "../../Phaser/Game/Game";
    import { roomScreenStore, type RoomScreen } from "../../Stores/RoomScreenStore";
    import LoginScene from "../Login/LoginScene.svelte";
    import SelectCompanionScene from "../SelectCompanion/SelectCompanionScene.svelte";
    import WokaScene from "../Woka/WokaScene.svelte";

    /**
     * The name, avatar or companion screen, the same one as at the door, opened on top of the running room. The room is
     * only dimmed behind it: you are never taken out of it, so the others, your microphone and your camera stay as they
     * were.
     */
    export let game: Game;
    export let screen: RoomScreen;

    let box: HTMLDivElement;

    // Tab stays on this screen: the room's buttons are behind it
    function keepTabInside(event: KeyboardEvent) {
        if (event.key !== "Tab") return;
        const stops = Array.from(box.querySelectorAll<HTMLElement>("button:not([disabled]), input, a[href]")).filter(
            (stop) => stop.offsetParent !== null
        );
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === box)) {
            event.preventDefault();
            last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    }

    onMount(() => {
        // So that Enter saves here, and does not press whatever was last clicked in the room (the name field takes
        // the focus by itself)
        if (!box.contains(document.activeElement)) box.focus();
    });

    // Also when the screen goes away by itself (the room changes): it does not come back later on its own
    onDestroy(() => roomScreenStore.set(undefined));
</script>

<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
<div
    bind:this={box}
    class="room-screen fixed inset-0 z-[2100] h-dvh overflow-y-auto pointer-events-auto outline-none"
    data-testid="roomScreen"
    role="dialog"
    aria-modal="true"
    tabindex="-1"
    on:keydown={keepTabInside}
>
    {#if screen === "name"}
        <LoginScene {game} inRoom />
    {:else if screen === "avatar"}
        <WokaScene inRoom />
    {:else}
        <SelectCompanionScene {game} inRoom />
    {/if}
</div>

<style lang="scss">
    .room-screen {
        background: rgb(16 12 28 / 0.66);
    }
    /* At the door these screens have a solid backdrop of their own; here the room shows through */
    .room-screen :global(.woka-backdrop),
    .room-screen :global(.companion-backdrop) {
        display: none;
    }
    /* Both pickers reserve the inline end of their heading for Close. In Arabic that is the left edge. */
    :global([dir="rtl"]) .room-screen :global(.selectCharacterSceneClose),
    :global([dir="rtl"]) .room-screen :global(.selectCompanionSceneClose) {
        right: auto !important;
        left: 0.75rem;
        @media (min-width: 768px) {
            left: 1rem;
        }
    }
</style>
