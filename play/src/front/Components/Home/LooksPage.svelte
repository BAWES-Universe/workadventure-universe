<script lang="ts">
    import { tick } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { swipeSideways } from "../../Home/swipeSideways";
    import HomeSheet from "./HomeSheet.svelte";
    import { IconArrowLeft } from "@wa-icons";

    /** Choosing how you look: how it looks on you, and what there is to choose from. One under the other on a phone. */
    export let title: string;
    export let hint: string | undefined = undefined;
    /** What the picked one is taken with. */
    export let action: string;
    export let ready: boolean;
    export let busy = false;
    /** Why the last try did not work. */
    export let problem = "";
    export let status: "loading" | "failed" | "ready";
    export let retry: () => void;
    export let onSave: () => void;
    /** The shelf that is open among these, in the order of their chips: a finger that goes sideways opens the next. */
    export let shelves: unknown[] = [];
    export let shelf: unknown = undefined;
    /** The picture reaches the edges of the page: beside it, the title is over the choices. */
    export let wide = false;

    $: words = $LL.home.looks;
    $: phone = $chatSheetLayoutStore;
    $: beside = wide && !phone;

    let page: HTMLElement;
    let choices: HTMLElement;
    $: opened(shelf);
    /** A shelf opens at its top, with its chip in sight. */
    function opened(_shelf: unknown) {
        if (page) page.scrollTop = 0;
        void tick().then(() => {
            const chip = choices?.querySelector('.uh-chips [aria-selected="true"]');
            chip?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
        });
    }
    function swipe(step: 1 | -1) {
        const at = shelves.indexOf(shelf);
        shelf = shelves[Math.min(Math.max(at + step, 0), shelves.length - 1)];
    }
</script>

<HomeSheet label={title} page size="lg" ownTop={beside}>
    <div slot="title" class="uh-grow">
        <h2 class="uh-h">{title}</h2>
        {#if hint}<p class="uh-t2">{hint}</p>{/if}
    </div>
    <div class="body" class:phone>
        <div class="on-you"><slot name="picture" /></div>
        <div class="choices" bind:this={choices}>
            {#if beside}
                <div class="uh-hd">
                    <button
                        type="button"
                        class="uh-ib g"
                        aria-label={$LL.home.back()}
                        data-testid="homeSheetBack"
                        on:click={() => homeSheetStore.back()}
                    >
                        <IconArrowLeft font-size="20" class="rtl:-scale-x-100" />
                    </button>
                    <div class="uh-grow">
                        <h2 class="uh-h">{title}</h2>
                        {#if hint}<p class="uh-t2">{hint}</p>{/if}
                    </div>
                </div>
            {/if}
            <slot name="chips" />
            <div class="uh-scroll" bind:this={page} use:swipeSideways={shelves.length > 1 ? swipe : undefined}>
                {#if status === "ready"}
                    <slot />
                {:else if status === "failed"}
                    <div class="uh-none" role="status">
                        <p>{words.notLoaded()}</p>
                        <button type="button" class="uh-sec" on:click={retry}>{words.tryAgain()}</button>
                    </div>
                {:else}
                    <div class="uh-tiles" aria-hidden="true">
                        {#each Array(15) as _, tile (tile)}<span class="uh-sk tile" />{/each}
                    </div>
                {/if}
            </div>
            <div class="uh-foot">
                {#if problem}<p class="uh-bad" role="alert">{problem}</p>{/if}
                <button
                    type="button"
                    class="uh-cta"
                    disabled={!ready || busy}
                    aria-busy={busy}
                    data-testid="looksSave"
                    on:click={onSave}
                >
                    {#if busy}<span class="uh-spin" />{/if}{action}
                </button>
            </div>
        </div>
    </div>
</HomeSheet>

<style>
    .body {
        display: grid;
        flex: 1;
        grid-template-columns: 400px minmax(0, 1fr);
        min-height: 0;
    }
    .body.phone {
        display: flex;
        flex-direction: column;
    }
    .on-you {
        position: relative;
        min-height: 0;
    }
    @media (max-height: 500px) {
        .body:not(.phone) {
            grid-template-columns: 300px minmax(0, 1fr);
        }
        .on-you {
            overflow-y: auto;
        }
    }
    .phone .on-you {
        flex: none;
    }
    .choices {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
    }
    .body:not(.phone) .choices {
        padding: 8px 8px 0;
    }
    .tile {
        height: 80px;
        border-radius: 18px;
    }
    .uh-foot p {
        text-align: center;
    }
</style>
