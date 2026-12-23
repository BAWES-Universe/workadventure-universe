<script lang="ts">
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { incomingRingStore } from "../../Chat/Stores/RingStore";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import { installApp } from "../../Install/InstallWiring";
    import { rememberVisitNoticeClosed, universeOfRoom, wasVisitNoticeClosed } from "./visitNotice";

    const { cardVisibleStore } = installApp;

    // What was closed just now, so the note goes even when the browser would not keep the answer.
    let closed: string | undefined;

    $: universe = universeOfRoom($gameSceneStore?.roomUrl);
    // Each person is told for themselves, also on a shared computer. Read again on every room entered.
    $: person = $gameSceneStore ? localUserStore.getLocalUser()?.uuid ?? "" : "";
    $: shown = universe !== undefined && `${universe}:${person}` !== closed && !wasVisitNoticeClosed(universe, person);
    // A call coming in and the install card take the same place: the note waits for them to go.
    $: waiting = $incomingRingStore !== undefined || $cardVisibleStore;

    function close() {
        if (universe === undefined) return;
        rememberVisitNoticeClosed(universe, person);
        closed = `${universe}:${person}`;
    }
</script>

{#if shown && !waiting}
    <!-- At the top of the game area. It stays until its button is pressed, and windows, calls and menus open over it. -->
    <div
        class="pointer-events-none absolute inset-x-0 top-[calc(12px+env(safe-area-inset-top))] z-[600] flex justify-center px-3 md:top-[88px]"
    >
        <div
            class="u-surface pointer-events-auto box-border flex max-w-md items-center gap-3 rounded-2xl py-3 pe-3 ps-4 text-sm text-white"
            role="status"
            aria-live="polite"
            transition:fly={{ y: -12, duration: 180 }}
            data-testid="visitNotice"
        >
            <span class="min-w-0 flex-1 text-start">{$LL.notification.visitSeen()}</span>
            <button
                type="button"
                class="m-0 min-h-[44px] flex-none rounded-full bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/20"
                on:click={close}
                data-testid="visitNoticeClose"
            >
                {$LL.notification.visitSeenOk()}
            </button>
        </div>
    </div>
{/if}
