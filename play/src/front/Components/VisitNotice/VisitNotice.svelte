<script lang="ts">
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import { rememberVisitNoticeClosed, universeOfRoom, wasVisitNoticeClosed } from "./visitNotice";

    // The universe closed just now, so the note goes even when the browser would not keep the answer.
    let closed: string | undefined;

    $: universe = universeOfRoom($gameSceneStore?.roomUrl);
    $: shown = universe !== undefined && universe !== closed && !wasVisitNoticeClosed(universe);

    function close() {
        if (universe === undefined) return;
        rememberVisitNoticeClosed(universe);
        closed = universe;
    }
</script>

{#if shown}
    <!-- Where the short notes sit (top centre). It stays until its button is pressed and never covers the game. -->
    <div
        class="pointer-events-none fixed inset-x-0 top-[calc(12px+env(safe-area-inset-top))] z-[2090] flex justify-center px-3 md:top-[88px]"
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
