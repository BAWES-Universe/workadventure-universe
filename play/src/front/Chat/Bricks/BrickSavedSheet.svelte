<script lang="ts">
    import { onMount } from "svelte";
    import { fly } from "svelte/transition";
    import { closeModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import type { MemoryUpdated } from "./Brick";
    import { correctionList } from "./BrickCorrections";
    import CorrectionField from "./CorrectionField.svelte";
    import { keepFocusInside } from "./keepFocusInside";
    import { loadSharedFacts, saveSharedFact, sharedFacts } from "./SharedFacts";
    import { IconX } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * What a tap on "Memory updated" opens (universe-ux #135): the words that were saved, "Use for all my Bricks", Edit and Undo.
     * Only the person's own tap here gives it to their other Bricks.
     */
    export let isOpen: boolean;
    export let botId: string;
    export let saved: MemoryUpdated;

    const list = correctionList(botId);
    let editing = false;
    let busy = false;

    $: words = $list.items.find((one) => one.id === saved.id)?.text ?? saved.text;
    $: forAll = $sharedFacts.facts.some((fact) => fact.offerId === saved.id || fact.text === words);

    onMount(() => {
        list.load().catch((error) => console.error(error));
        loadSharedFacts().catch((error) => console.error(error));
    });

    function useForAll() {
        if (busy) return;
        busy = true;
        saveSharedFact(words, saved.id)
            .then((refused) => {
                if (!refused) return;
                const shared = $LL.chat.brick.shared;
                warningMessageStore.addWarningMessage(
                    refused === "secret"
                        ? shared.saveSecret()
                        : refused === "full"
                        ? shared.saveFull()
                        : shared.saveFailed()
                );
            })
            .catch((error) => console.error(error))
            .finally(() => (busy = false));
    }

    function undo() {
        if (busy) return;
        busy = true;
        list.forget(saved.id)
            .then((gone) => {
                if (gone) closeModal();
                else warningMessageStore.addWarningMessage($LL.chat.brick.corrections.failed());
            })
            .catch((error) => console.error(error))
            .finally(() => (busy = false));
    }
</script>

{#if isOpen}
    <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
    <div class="ss-scrim" on:click|self={closeModal}>
        <div
            class="ss u-surface"
            role="dialog"
            aria-modal="true"
            aria-labelledby="saved-sheet-title"
            data-testid="brickSavedSheet"
            use:keepFocusInside={closeModal}
            transition:fly={{ y: 16, duration: 200 }}
        >
            <button
                type="button"
                class="u-close absolute top-2 end-2"
                aria-label={$LL.chat.brick.corrections.close()}
                data-testid="brickSavedClose"
                on:click={closeModal}
            >
                <IconX font-size="20" />
            </button>
            <h2 id="saved-sheet-title" class="ss-title">{$LL.chat.brick.corrections.saved()}</h2>
            {#if editing}
                <CorrectionField {botId} id={saved.id} text={words} onDone={() => (editing = false)} />
            {:else}
                <p class="ss-words" dir="auto" data-testid="brickSavedWords">{words}</p>
                {#if $sharedFacts.state !== "unavailable"}
                    <PageButton tall disabled={busy || forAll} testId="brickSavedForAll" on:click={useForAll}
                        >{forAll
                            ? $LL.chat.brick.corrections.usedAll()
                            : $LL.chat.brick.corrections.useAll()}</PageButton
                    >
                {/if}
                <div class="ss-row">
                    <PageButton tall disabled={busy} testId="brickSavedEdit" on:click={() => (editing = true)}
                        >{$LL.chat.brick.corrections.edit()}</PageButton
                    >
                    <PageButton tall danger disabled={busy} testId="brickSavedUndo" on:click={undo}
                        >{$LL.chat.brick.corrections.undo()}</PageButton
                    >
                </div>
            {/if}
        </div>
    </div>
{/if}

<style>
    .ss-scrim {
        position: fixed;
        inset: 0;
        z-index: 2001;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(0, 0, 0, 0.5);
        pointer-events: auto;
    }
    .ss {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-sizing: border-box;
        width: 100%;
        max-width: 428px;
        max-height: 100%;
        margin: 0;
        padding: 16px;
        overflow-y: auto;
        border-radius: 20px;
        color: #fff;
        text-align: start;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    @media (max-width: 640px) {
        .ss-scrim {
            align-items: flex-end;
            padding: 0;
        }
        .ss {
            max-width: none;
            padding-bottom: calc(16px + env(safe-area-inset-bottom));
            border-radius: 20px 20px 0 0;
        }
    }
    .ss-title {
        margin: 0;
        padding-inline-end: 40px;
        font-family: inherit;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: normal;
        text-transform: none;
        color: #b9a8ff;
    }
    .ss-words {
        margin: 0 0 2px;
        font-size: 15px;
        font-weight: 700;
        line-height: 1.4;
        overflow-wrap: anywhere;
    }
    .ss-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
    }
</style>
