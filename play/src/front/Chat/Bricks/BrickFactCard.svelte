<script lang="ts">
    import { onMount } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import type { FactOffer } from "./Brick";
    import { dismissSharedFact, loadSharedFacts, saveSharedFact, sharedFacts } from "./SharedFacts";

    /**
     * "Let all your Bricks know?" (universe-ux #135), in place of the Brick's message that asks. Only a tap on Save puts the fact on
     * the person's list; "Not now" closes the card on every device. Answered, it stays as one quiet line, or nothing.
     */
    export let offer: FactOffer;
    /** The Brick asking. */
    export let name: string;
    export let deleted: Readable<boolean> = readable(false);

    let busy = false;

    $: saved = $sharedFacts.facts.some((fact) => fact.offerId === offer.id);
    $: declined = !saved && $sharedFacts.declined.includes(offer.id);

    onMount(() => {
        loadSharedFacts().catch((error) => console.error(error));
    });

    function save() {
        if (busy) return;
        busy = true;
        saveSharedFact(offer.fact, offer.id)
            .then((refused) => {
                if (!refused) return;
                const words = $LL.chat.brick.shared;
                warningMessageStore.addWarningMessage(
                    refused === "secret"
                        ? words.saveSecret()
                        : refused === "full"
                        ? words.saveFull()
                        : words.saveFailed()
                );
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }

    function notNow() {
        if (busy) return;
        busy = true;
        dismissSharedFact(offer.fact, offer.id)
            .then((kept) => {
                if (!kept) warningMessageStore.addWarningMessage($LL.chat.brick.shared.notNowFailed());
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

{#if !$deleted && saved}
    <p class="done" data-testid="brickFactSaved">
        <span dir="auto">“{offer.fact}”</span>
        <span class="done-note">{$LL.chat.brick.shared.saved()}</span>
    </p>
{:else if !$deleted && !declined && $sharedFacts.state !== "loading" && $sharedFacts.state !== "unavailable"}
    <div class="fact" data-testid="brickFactCard">
        <span class="from">{$LL.chat.brick.suggests({ name })}</span>
        <span class="ask">{$LL.chat.brick.shared.ask()}</span>
        <span class="said" dir="auto">“{offer.fact}”</span>
        <button type="button" class="go" disabled={busy} data-testid="brickFactSave" on:click={save}
            >{$LL.chat.brick.shared.save()}</button
        >
        <button type="button" class="later" disabled={busy} data-testid="brickFactNotNow" on:click={notNow}
            >{$LL.chat.brick.shared.notNow()}</button
        >
    </div>
{/if}

<style>
    /* The same ink and soft violet ring as the question card, in line with the Brick's words */
    .fact {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: 420px;
        margin: 4px 16px 10px 52px;
        padding: 14px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.32), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    :global([dir="rtl"]) .fact,
    :global([dir="rtl"]) .done {
        margin-left: 16px;
        margin-right: 52px;
    }
    .from {
        font-size: 12px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .ask {
        font-size: 14px;
        font-weight: 700;
    }
    .said {
        font-size: 13px;
        color: rgba(255, 255, 255, 0.65);
    }
    button {
        min-height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        justify-content: center;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    button:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .go {
        background: linear-gradient(90deg, #8629fc, #4f56f6);
    }
    .later {
        background: rgba(255, 255, 255, 0.1);
    }
    .done {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 4px 16px 10px 52px;
        font-size: 13px;
        overflow-wrap: anywhere;
    }
    .done-note {
        font-size: 12px;
        color: #c4b5fd;
    }
</style>
