<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { openBrickChat } from "./BrickChat";
    import { noteOfferId, readBrickNight, stopBrickNight, type BrickNightState, type NightNote } from "./BrickNight";
    import { loadSharedFacts, saveSharedFact, sharedFacts } from "./SharedFacts";
    import "./BrickGroups.css";

    /**
     * A Brick's page as pictured (universe-ux #135): "While you were away" above "All your Bricks know" (the slot), "Overnight"
     * below it. Someone who never asked for a night sees only the slot.
     */
    export let botId: string;

    let night: BrickNightState | undefined;
    let busy = false;
    let savedHere: number[] = [];

    // Another account on the same page: these notes were the one before's
    let account = 0;

    function read() {
        const asked = account;
        readBrickNight(botId)
            .then((read) => {
                if (asked !== account) return undefined;
                night = read;
                // A Save button must know what is already saved
                if (read?.notes.some((note) => note.kind === "save")) return loadSharedFacts();
                return undefined;
            })
            .catch((error) => console.error(error));
    }

    onMount(() => {
        read();
        return botApiService.onIdentityChange(() => {
            account++;
            night = undefined;
            savedHere = [];
            read();
        });
    });

    $: saved = (night?.notes ?? []).map(
        (note, index) =>
            savedHere.includes(index) ||
            $sharedFacts.facts.some(
                (fact) => fact.offerId === noteOfferId(botId, night?.notesAt ?? null, index) || fact.text === note.fact
            )
    );

    function save(note: NightNote, index: number) {
        if (busy || !note.fact) return;
        busy = true;
        saveSharedFact(note.fact, noteOfferId(botId, night?.notesAt ?? null, index))
            .then((refused) => {
                const words = $LL.chat.brick.shared;
                if (!refused) savedHere = [...savedHere, index];
                else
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

    function open() {
        openBrickChat(botId).catch((error) => console.error(error));
    }

    function stop() {
        if (busy || !night) return;
        busy = true;
        stopBrickNight(botId)
            .then((stopped) => {
                if (stopped && night) night = { ...night, on: false };
                else if (!stopped) warningMessageStore.addWarningMessage($LL.chat.brick.night.stopFailed());
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

{#if night && night.notes.length > 0}
    <div class="bkg" data-testid="brickAwayNotes">
        <span class="bkg-cap">{$LL.chat.brick.night.away()}</span>
        {#each night.notes as note, index (index)}
            <div class="bkg-tap" data-testid="brickAwayNote">
                <span class="bkg-mtx">
                    <span class="bkg-t bn-note" dir="auto">{note.text}</span>
                    {#if note.kind === "save"}
                        <!-- Exactly what Save keeps: the sentence above is the Brick's and may not say the same -->
                        <span class="bn-fact" dir="auto" data-testid="brickAwayFact">“{note.fact}”</span>
                    {/if}
                </span>
                {#if note.kind === "save"}
                    {#if saved[index]}
                        <span class="bn-done">{$LL.chat.brick.night.saved()}</span>
                    {:else}
                        <PageButton disabled={busy} testId="brickAwaySave" on:click={() => save(note, index)}
                            >{$LL.chat.brick.night.save()}</PageButton
                        >
                    {/if}
                {:else if note.kind === "open"}
                    <PageButton testId="brickAwayOpen" on:click={open}>{$LL.chat.brick.night.open()}</PageButton>
                {/if}
            </div>
        {/each}
    </div>
{/if}

<slot />

{#if night?.on}
    <div class="bkg" data-testid="brickOvernight">
        <span class="bkg-cap gap">{$LL.chat.brick.night.overnight()}</span>
        <div class="bkg-tap">
            <span class="bkg-mtx"><span class="bkg-t bn-note">{$LL.chat.brick.night.thinks()}</span></span>
            <PageButton disabled={busy} testId="brickOvernightStop" on:click={stop}
                >{$LL.chat.brick.night.stop()}</PageButton
            >
        </div>
    </div>
{/if}

<style>
    /* A note is a whole sentence: it wraps and is never cut short */
    .bn-note {
        white-space: normal;
        overflow-wrap: anywhere;
    }
    .bn-fact {
        display: block;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
        overflow-wrap: anywhere;
    }
    .bn-done {
        flex: none;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
