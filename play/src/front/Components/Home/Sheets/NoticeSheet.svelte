<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { openOrbitPage } from "../../../external-modules/admin-api/index";
    import { countLocaleStore } from "../../../Home/Digits";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { homeToastStore } from "../../../Home/HomeToast";
    import type { Notice } from "../../../Home/Notices";
    import { putNoticeAway, sayNotice } from "../../../Home/Notices";
    import HomeSheet from "../HomeSheet.svelte";
    import AppSignedOut from "./AppSignedOut.svelte";
    import KeyStopped from "./KeyStopped.svelte";

    /** Something that waits for you, opened from You: what happened, and one press to fix it. */
    export let notice: Notice;

    let busy = false;
    $: said = sayNotice($LL, $countLocaleStore, notice);
    $: page = notice.href;

    function open(href: string) {
        homeSheetStore.set(undefined);
        openOrbitPage(href);
    }
    async function putAway() {
        busy = true;
        try {
            await putNoticeAway(notice);
            homeSheetStore.set(undefined);
        } catch (error) {
            console.error("Could not put the notice away", error);
            homeToastStore.show($LL.home.looks.notSaved());
        } finally {
            busy = false;
        }
    }
</script>

<HomeSheet label={said.title} title={said.title}>
    {#if notice.fix?.kind === "ai-key"}
        <KeyStopped fix={notice.fix} onOpen={open} />
    {:else if notice.fix?.kind === "signin" && notice.fix.signIn}
        <AppSignedOut signIn={notice.fix.signIn} hint={said.hint} />
    {:else}
        <p class="uh-mut hint uh-own" dir="auto">{said.hint}</p>
        <div class="uh-foot">
            <button type="button" class="uh-cta" disabled={busy} data-testid="noticeAway" on:click={putAway}>
                {$LL.home.fix.gotIt()}
            </button>
            {#if page}
                <button type="button" class="uh-sec" data-testid="noticeOpen" on:click={() => open(page)}>
                    {$LL.home.fix.open()}
                </button>
            {/if}
        </div>
    {/if}
</HomeSheet>

<style>
    .hint {
        padding: 0 16px 10px;
        overflow-wrap: anywhere;
    }
</style>
