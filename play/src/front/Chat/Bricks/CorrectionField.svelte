<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { correctionList } from "./BrickCorrections";
    import "./BrickGroups.css";

    /** One saved correction being changed in place: the words, Cancel and Save. */
    export let botId: string;
    export let id: string;
    export let text: string;
    export let onDone: () => void;

    /** The most one holds (Orbit's limit). */
    const MAX = 200;

    let draft = text;
    let busy = false;

    function save() {
        const words = draft.trim();
        if (!words || busy) return;
        busy = true;
        correctionList(botId)
            .edit(id, words)
            .then((refused) => {
                if (!refused) return onDone();
                const say = $LL.chat.brick.corrections;
                warningMessageStore.addWarningMessage(
                    refused === "secret" ? say.secret() : refused === "known" ? say.known() : say.failed()
                );
            })
            .catch((error) => console.error(error))
            .finally(() => (busy = false));
    }
</script>

<div class="cf">
    <textarea
        class="bkg-field"
        rows="2"
        dir="auto"
        maxlength={MAX}
        aria-label={$LL.chat.brick.corrections.field()}
        data-testid="correctionField"
        bind:value={draft}
    />
    <div class="cf-row">
        <PageButton tall disabled={busy} testId="correctionCancel" on:click={onDone}
            >{$LL.chat.brick.corrections.cancel()}</PageButton
        >
        <PageButton tall go disabled={busy || !draft.trim()} testId="correctionSave" on:click={save}
            >{$LL.chat.brick.corrections.save()}</PageButton
        >
    </div>
</div>

<style>
    .cf {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .cf-row {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
</style>
