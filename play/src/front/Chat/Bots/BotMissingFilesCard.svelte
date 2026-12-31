<script lang="ts">
    import { onDestroy } from "svelte";
    import type { Readable } from "svelte/store";
    import { missingFilesLine, type MissingFilesCard } from "@workadventure/shared-utils/src/MissingFiles";
    import { LL, locale } from "../../../i18n/i18n-svelte";
    import { IconInfoCircle } from "@wa-icons";

    /**
     * The row under a Brick's reply when a file did not arrive (game #2247; approved 31 Dec 2026): what is missing, and "Send again" while
     * there is a file to send. The bot server edits the same notice once it has tried.
     */
    export let files: Readable<MissingFilesCard | undefined>;
    export let sendAgain: (() => Promise<void>) | undefined = undefined;

    /** A download and an upload can take a while: after this the button comes back, and the bot server still never sends twice */
    const WAIT_MS = 90_000;
    /** Past this many characters the words no longer read well in the narrow column beside the button */
    const LONG_LINE = 64;

    let sending = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let seenRound = 0;
    /** Which tap is the one being waited for: an earlier one that fails late says nothing about it */
    let attempt = 0;

    $: card = $files;
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: line = card ? missingFilesLine(card, language) : "";
    // Short words stand beside the button; several names get the whole width, with the button under them
    $: long = line.length > LONG_LINE;
    // The bot server has tried: the row says how it went, and the button can be tapped again if it still shows
    $: if (card && card.round !== seenRound) {
        seenRound = card.round;
        done();
    }

    function done() {
        sending = false;
        clearTimeout(retry);
    }

    function take() {
        if (!sendAgain || sending) return;
        sending = true;
        const mine = ++attempt;
        retry = setTimeout(done, WAIT_MS);
        sendAgain().catch((error) => {
            console.warn("Could not ask for the files again", error);
            if (mine === attempt) done();
        });
    }

    onDestroy(() => clearTimeout(retry));
</script>

{#if card && line}
    <div class="missing-files" class:long dir={language === "ar" ? "rtl" : "ltr"} data-testid="botMissingFiles">
        <IconInfoCircle class="missing-files-icon" font-size={17} />
        <span class="missing-files-words">{line}</span>
        {#if card.again && sendAgain && Date.now() < card.until}
            <button type="button" disabled={sending} on:click={take} data-testid="botMissingFilesAgain">
                {sending ? $LL.chat.filesMissing.sending() : $LL.chat.filesMissing.again()}
            </button>
        {/if}
    </div>
{/if}

<style lang="scss">
    .missing-files {
        display: flex;
        align-items: center;
        gap: 8px 10px;
        min-width: 0;
        max-width: 100%;
        padding: 8px;
        padding-inline-start: 12px;
        border: 1px solid rgb(251 191 36 / 0.3);
        border-radius: 14px;
        background: #282028;
        color: white;
    }
    .missing-files :global(.missing-files-icon) {
        flex: none;
        color: #fbbf24;
    }
    .long {
        flex-wrap: wrap;
    }
    .long .missing-files-words {
        flex-basis: calc(100% - 40px);
    }
    .long :global(.missing-files-icon) {
        align-self: flex-start;
    }
    .missing-files-words {
        flex: 1 1 0;
        min-width: 0;
        font-size: 13px;
        font-weight: 600;
        line-height: 1.35;
        overflow-wrap: anywhere;
    }
    button {
        flex: none;
        margin: 0;
        margin-inline-start: auto;
        min-height: 36px;
        padding: 0 16px;
        border: 1px solid rgb(255 255 255 / 0.18);
        border-radius: 999px;
        background: rgb(255 255 255 / 0.08);
        color: white;
        font-size: 13px;
        font-weight: 700;
    }
    button:hover:not(:disabled) {
        background: rgb(255 255 255 / 0.14);
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 1px;
    }
    button:disabled {
        opacity: 0.6;
    }
</style>
