<script lang="ts">
    import { onMount } from "svelte";
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { gameSceneIsLoadedStore } from "../../Stores/GameSceneStore";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { chatVisibilityStore } from "../../Stores/ChatStore";
    import { openHereSheetUpStore } from "../../Stores/OpenHereSheetStore";
    import { canOpenOrbit, openOrbitPage } from "../../external-modules/admin-api";
    import { walkBarInLayoutStore, walkThroughOf } from "./walkThrough";
    import { IconWalk } from "@wa-icons";

    // Read again each time a map finishes loading: the page does not reload between rooms.
    $: room = $gameSceneIsLoadedStore ? gameManager.getCurrentGameScene().room : undefined;
    $: walk = room ? walkThroughOf(room.href) : null;

    /** In the camera area, above the tiles (PresentationLayout), so it never covers them. */
    export let inline = false;

    // The camera area takes the bar while it is on screen; the one over the map steps aside meanwhile.
    onMount(() => {
        if (!inline) return;
        walkBarInLayoutStore.update((count) => count + 1);
        return () => walkBarInLayoutStore.update((count) => count - 1);
    });

    function open(path: string) {
        if (canOpenOrbit()) openOrbitPage(path);
    }
</script>

{#if walk && room && (inline || $walkBarInLayoutStore === 0)}
    <div
        class={inline
            ? "pointer-events-auto flex-none mx-auto mt-5 mb-2 max-w-[calc(100%-24px)] mobile:mt-0 mobile:w-[calc(100%-24px)]"
            : "fixed z-[1100] pointer-events-auto inset-x-3 top-[calc(12px+env(safe-area-inset-top))] md:inset-x-0 md:top-20 md:mx-auto md:w-max"}
        in:fly={{ y: -12, duration: 180 }}
        data-testid="walk-through-bar"
    >
        <div
            class="u-surface rounded-[28px] md:rounded-full text-white flex flex-wrap items-center gap-x-4 gap-y-2 p-2"
        >
            <div class="flex flex-1 items-center gap-3 ps-3 min-w-0">
                <IconWalk font-size="20" class="flex-none text-violet-300" />
                <div class="min-w-0 leading-tight">
                    <div class="text-sm font-bold truncate">{$LL.walkThrough.trying({ map: room.roomName ?? "" })}</div>
                    <div class="text-xs text-white/60">{$LL.walkThrough.onlyYou()}</div>
                </div>
            </div>
            <div class="flex w-full md:w-auto gap-2 mobile:hidden">
                <button
                    type="button"
                    class="flex-1 md:flex-none h-11 rounded-full px-4 text-sm font-bold bg-white/10 hover:bg-white/20"
                    on:click={() => walk && open(walk.back)}
                >
                    {$LL.walkThrough.back()}
                </button>
                {#if walk.use}
                    <button
                        type="button"
                        class="u-cta flex-1 md:flex-none h-11 rounded-full px-5 text-sm font-bold"
                        on:click={() => walk?.use && open(walk.use)}
                    >
                        {$LL.walkThrough.use()}
                    </button>
                {/if}
            </div>
        </div>
    </div>
{/if}

<!-- On a phone the two buttons sit at the bottom, above the game's own bar and clear of the column on the right.
     Apart, so that you still see yourself between them where the map ends at the bottom. -->
{#if walk && !inline && !$chatVisibilityStore && !$openHereSheetUpStore}
    <div
        class="hidden mobile:flex justify-between gap-2 fixed z-[1100] pointer-events-none left-2 right-[68px] bottom-[calc(104px+env(safe-area-inset-bottom))] text-white"
        data-testid="walk-through-buttons"
    >
        <button
            type="button"
            class="u-surface pointer-events-auto h-12 rounded-full px-4 text-sm font-bold"
            on:click={() => walk && open(walk.back)}
        >
            {$LL.walkThrough.back()}
        </button>
        {#if walk.use}
            <button
                type="button"
                class="u-cta pointer-events-auto h-12 rounded-full px-4 text-sm font-bold"
                on:click={() => walk?.use && open(walk.use)}
            >
                {$LL.walkThrough.use()}
            </button>
        {/if}
    </div>
{/if}
