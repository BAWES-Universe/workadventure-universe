<script lang="ts">
    /**
     * Sign-ins the owner made with "Open browser" are kept for the Brick's later work until they forget them: said on the Brick's page, with the button that does it.
     */
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { LL } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { forgetBrickSignIns } from "./BrickComputerStore";
    import type { BrickRef } from "./BrickScreenStore";

    export let brick: BrickRef;

    let busy = false;
    function forget() {
        if (busy) return;
        busy = true;
        forgetBrickSignIns(brick.id)
            .then((ok) => {
                if (!ok) warningMessageStore.addWarningMessage($LL.chat.brick.browser.forgetFailed());
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

<div class="kept" data-testid="brickComputerSignIns">
    <span class="kept-line">{$LL.chat.brick.browser.signInsKept({ name: brick.name })}</span>
    <PageButton tall disabled={busy} testId="brickComputerForgetSignIns" on:click={forget}
        >{$LL.chat.brick.browser.forget()}</PageButton
    >
</div>

<style>
    .kept {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
        padding: 6px 4px;
    }
    .kept-line {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
