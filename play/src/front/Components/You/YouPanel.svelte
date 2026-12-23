<script lang="ts">
    import { onDestroy } from "svelte";
    import { LL } from "../../../i18n/i18n-svelte";
    import { connectionManager } from "../../Connection/ConnectionManager";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { gameSceneIsLoadedStore } from "../../Stores/GameSceneStore";
    import { inputFormFocusStore } from "../../Stores/UserInputStore";
    import { joinDesktopStore } from "../../Stores/JoinDesktopStore";
    import { youPanelStore, type YouPanelTab } from "../../Stores/YouPanelStore";
    import YouNameTab from "./YouNameTab.svelte";
    import YouAvatarTab from "./YouAvatarTab.svelte";
    import YouCompanionTab from "./YouCompanionTab.svelte";
    import { IconX } from "@wa-icons";

    let panel: HTMLElement | undefined;

    $: phone = !$joinDesktopStore;
    // A name given by the sign-in can't be changed here, as on the menu
    $: nameAllowed = $youPanelStore !== undefined && connectionManager.currentRoom?.opidWokaNamePolicy !== "force_opid";
    $: tabs = (nameAllowed ? ["name", "avatar", "companion"] : ["avatar", "companion"]) as YouPanelTab[];
    $: tab = $youPanelStore && tabs.includes($youPanelStore) ? $youPanelStore : $youPanelStore && tabs[0];

    function close() {
        youPanelStore.set(undefined);
    }

    // Another room has other avatars to offer, and a full screen takes the game's place
    const unsubscribe = gameSceneIsLoadedStore.subscribe((loaded) => {
        if (!loaded) close();
    });
    onDestroy(unsubscribe);

    /** The camera keeps your avatar in the part of the room the panel leaves free, and takes it back after. */
    function makesRoom(node: HTMLElement) {
        const reposition = () => gameManager.tryGetCurrentGameScene()?.reposition();
        const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reposition);
        observer?.observe(node);
        reposition();
        // The tab is focused for keyboards and screen readers
        node.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
        return {
            destroy() {
                observer?.disconnect();
                inputFormFocusStore.set(false);
                reposition();
            },
        };
    }

    // While the keyboard is in the panel it doesn't walk the avatar. A tap on the room gives it back.
    function onFocusIn() {
        inputFormFocusStore.set(true);
    }

    function onFocusOut(event: FocusEvent) {
        if (!(event.relatedTarget instanceof Node) || !panel?.contains(event.relatedTarget)) {
            inputFormFocusStore.set(false);
        }
    }

    function onPointerDownOutside(event: PointerEvent) {
        if (!panel || !(event.target instanceof Node) || panel.contains(event.target)) return;
        if (document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)) {
            document.activeElement.blur();
        }
    }

    function onKeyDown(event: KeyboardEvent) {
        if (event.key !== "Escape" || !panel) return;
        const focused = document.activeElement;
        if (focused !== document.body && !panel.contains(focused)) return;
        event.stopPropagation();
        close();
    }

    // Phones: dragging the handle down closes the sheet, as tapping it does
    let dragFrom: number | undefined;
    function onHandleTouchStart(event: TouchEvent) {
        dragFrom = event.touches[0]?.clientY;
    }
    function onHandleTouchEnd(event: TouchEvent) {
        const to = event.changedTouches[0]?.clientY;
        if (dragFrom !== undefined && to !== undefined && to - dragFrom > 40) close();
        dragFrom = undefined;
    }
</script>

<svelte:window on:keydown={onKeyDown} on:pointerdown|capture={onPointerDownOutside} />

{#if tab}
    <div
        bind:this={panel}
        class="you-panel u-join-card screen-blocker pointer-events-auto"
        class:you-phone={phone}
        role="dialog"
        aria-label={$LL.you.title()}
        data-testid="youPanel"
        use:makesRoom
        on:focusin={onFocusIn}
        on:focusout={onFocusOut}
    >
        {#if phone}
            <button
                type="button"
                class="you-handle youPanelClose"
                aria-label={$LL.you.close()}
                on:click={close}
                on:touchstart|passive={onHandleTouchStart}
                on:touchend={onHandleTouchEnd}
            >
                <span />
            </button>
        {:else}
            <header class="flex items-center justify-between gap-3 flex-none">
                <h2 class="m-0 text-[17px] font-bold text-white normal-case tracking-normal">{$LL.you.title()}</h2>
                <button
                    type="button"
                    class="u-close !bg-white/5 youPanelClose"
                    aria-label={$LL.you.close()}
                    title={$LL.you.close()}
                    on:click={close}
                >
                    <IconX font-size="20" />
                </button>
            </header>
        {/if}

        <div class="you-tabs" role="tablist" aria-label={$LL.you.title()}>
            {#each tabs as item (item)}
                <button
                    type="button"
                    role="tab"
                    class="you-segment"
                    aria-selected={tab === item}
                    data-testid={`youPanelTab-${item}`}
                    on:click={() => youPanelStore.set(item)}
                >
                    {$LL.you.tabs[item]()}
                </button>
            {/each}
        </div>

        {#if tab === "name"}
            <YouNameTab done={close} {phone} />
        {:else if tab === "avatar"}
            <YouAvatarTab done={close} {phone} />
        {:else}
            <YouCompanionTab done={close} {phone} />
        {/if}
    </div>
{/if}

<style lang="scss">
    .you-panel {
        position: absolute;
        top: 0.5rem;
        inset-inline-end: 0.5rem;
        z-index: 320;
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
        width: 25rem;
        max-height: calc(100% - 1rem);
        padding: 1.125rem 1.25rem 1.25rem;
    }
    .you-phone {
        position: fixed;
        top: auto;
        bottom: 0;
        inset-inline: 0;
        z-index: 1001;
        width: 100%;
        max-height: 62dvh;
        gap: 0.625rem;
        padding: 0 1rem calc(1rem + env(safe-area-inset-bottom));
        border-radius: 24px 24px 0 0;
    }
    .you-handle {
        display: flex;
        flex: none;
        justify-content: center;
        width: 100%;
        margin: 0;
        padding: 0.625rem 0 0.375rem;
        cursor: pointer;
        touch-action: none;
    }
    .you-handle span {
        width: 2.75rem;
        height: 0.3125rem;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.35);
    }
    .you-tabs {
        display: flex;
        flex: none;
        border-radius: 9999px;
        background: rgba(10, 8, 20, 0.45);
    }
    .you-segment {
        flex: 1;
        min-width: 0;
        height: 2.75rem;
        margin: 0;
        padding: 0 0.5rem;
        border-radius: 9999px;
        font-family: inherit;
        font-size: 0.875rem;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.7);
        cursor: pointer;
    }
    .you-segment[aria-selected="true"] {
        color: #fff;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .you-segment:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
    }

    /* What the three tabs share */
    .you-panel :global(.you-tab) {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        min-height: 0;
        margin: 0;
    }
    .you-panel :global(.you-body) {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        min-height: 0;
        overflow-y: auto;
        /* room for focus rings and the check on a tile */
        padding: 2px;
    }
    .you-panel :global(.you-pills) {
        display: flex;
        flex: none;
        gap: 0.375rem;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .you-panel :global(.you-tiles) {
        gap: 0.5rem;
        padding: 2px;
    }
    .you-panel :global(.you-tiles-grid) {
        display: grid;
        flex: none;
        grid-template-columns: repeat(5, minmax(0, 1fr));
    }
    .you-panel :global(.you-tiles-scroll) {
        flex: 0 1 auto;
        min-height: 9rem;
        max-height: 14rem;
        overflow-y: auto;
        align-content: start;
    }
    .you-panel :global(.you-tiles-row) {
        display: flex;
        flex: none;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .you-panel :global(.you-tiles-row .you-tile) {
        flex: none;
        width: 4rem;
    }
    .you-panel :global(.you-spinner) {
        align-self: center;
        width: 2.5rem;
        height: 2.5rem;
        margin: 1.5rem 0;
        border-radius: 50%;
        border: 3px solid rgba(255, 255, 255, 0.12);
        border-top-color: #a78bfa;
        animation: you-spin 900ms linear infinite;
    }
    @keyframes -global-you-spin {
        to {
            transform: rotate(360deg);
        }
    }
</style>
