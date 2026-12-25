<script lang="ts">
    import { z } from "zod";
    import LL from "../../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../../Home/Digits";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { refreshGlance } from "../../../Home/Glance";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { homeToastStore } from "../../../Home/HomeToast";
    import type { KeyFix } from "../../../Home/Notices";
    import { refreshNotices, sayWhyKeyStopped } from "../../../Home/Notices";

    /** An AI key of yours that stopped: why, what your Bricks do meanwhile, and what brings it back. */
    export let fix: KeyFix;
    export let onOpen: (orbitPage: string) => void;

    const checked = z.object({ status: z.enum(["working", "down", "busy"]) });

    let busy = false;
    let failure = "";
    let ifDown = fix.ifDown;
    $: words = $LL.home.fix;
    // A key its provider refuses stays refused: trying it again is for the others.
    $: refused = fix.reason === "rejected";

    async function act(what: () => Promise<void>) {
        busy = true;
        failure = "";
        await what()
            .catch((error: unknown) => {
                console.error("Could not fix the AI key", error);
                failure = $LL.home.looks.notSaved();
            })
            .finally(() => (busy = false));
    }
    const newKey = () => onOpen(`/admin/you/ai-keys?replace=${encodeURIComponent(fix.id)}`);
    const tryNow = () =>
        act(async () => {
            const { status } = checked.parse(await botApiService.checkMyAiKey(fix.id));
            if (status !== "working") {
                failure = words.stillSilent();
                return;
            }
            refreshNotices();
            refreshGlance().catch((error: unknown) => console.info("Could not count", error));
            homeSheetStore.set(undefined);
            homeToastStore.show(words.keyBack({ key: fix.name }));
        });
    const useUniverse = () =>
        act(async () => {
            await botApiService.useUniverseAiWhileDown(fix.id);
            ifDown = "universe-ai";
            refreshNotices();
        });
</script>

<div class="why uh-mut">
    <p>{sayWhyKeyStopped($LL, $countLocaleStore, fix)}</p>
    <p data-testid="keyMeanwhile">{ifDown === "stop" ? words.bricksWait() : words.bricksUseUniverse()}</p>
    {#if failure}<p class="failure" role="alert">{failure}</p>{/if}
</div>
<div class="uh-foot">
    {#if refused}
        <button type="button" class="uh-cta" data-testid="keyNew" on:click={newKey}>{words.newKey()}</button>
    {:else}
        <button type="button" class="uh-cta" disabled={busy} data-testid="keyTry" on:click={tryNow}>
            {words.tryNow()}
        </button>
    {/if}
    {#if ifDown === "stop"}
        <button type="button" class="uh-sec" disabled={busy} data-testid="keyUniverse" on:click={useUniverse}>
            {words.useUniverse()}
        </button>
    {:else if !refused}
        <button type="button" class="uh-sec" data-testid="keyNew" on:click={newKey}>{words.newKey()}</button>
    {/if}
</div>

<style>
    .why {
        display: grid;
        gap: 6px;
        padding: 0 16px 10px;
    }
    .failure {
        color: #fca5a5;
    }
</style>
