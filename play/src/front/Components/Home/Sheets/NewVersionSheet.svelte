<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { NEW_VERSION_COUNTDOWN_MS, canAutoReload, recordAutoReload } from "../../../Connection/NewVersionReload";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconRefresh } from "@wa-icons";

    /**
     * This page is older than Universe itself: rooms don't let it in, and everything else goes on. Whoever was in a room
     * gets back to it by itself after a moment, unless they close this; whoever only looks in decides when.
     */
    export let wasInRoom: boolean;

    let seconds: number | undefined;
    $: words = $LL.home.newVersion;

    const load = () => window.location.reload();

    onMount(() => {
        if (!wasInRoom || !canAutoReload()) return;
        const until = Date.now() + NEW_VERSION_COUNTDOWN_MS;
        const tick = () => {
            seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
            if (seconds > 0) return;
            clearInterval(ticking);
            recordAutoReload();
            load();
        };
        const ticking = setInterval(tick, 250);
        tick();
        return () => clearInterval(ticking);
    });
</script>

<HomeSheet label={words.title()}>
    <div class="new" data-testid="newVersion">
        <span class="icon"><IconRefresh font-size="28" aria-hidden="true" /></span>
        <h2 class="uh-h">{words.title()}</h2>
        <p class="uh-mut">{words.hint()}</p>
        {#if seconds !== undefined}
            <p class="uh-mut" data-testid="newVersionSeconds">{$LL.warning.newVersion.countdown({ seconds })}</p>
        {/if}
    </div>
    <div class="uh-foot">
        <button type="button" class="uh-cta" data-testid="newVersionLoad" on:click={load}>{words.load()}</button>
    </div>
</HomeSheet>

<style>
    .new {
        display: grid;
        justify-items: center;
        gap: 8px;
        padding: 26px 24px 14px;
        text-align: center;
    }
    .new h2 {
        font-size: 20px;
        text-wrap: balance;
    }
    .new p {
        max-width: 320px;
        text-wrap: pretty;
    }
    .icon {
        display: grid;
        place-items: center;
        width: 68px;
        height: 68px;
        margin-bottom: 4px;
        border-radius: 50%;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
</style>
