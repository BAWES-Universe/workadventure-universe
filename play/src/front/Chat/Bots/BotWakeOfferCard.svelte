<script lang="ts">
    import { readable, type Readable } from "svelte/store";
    import { tick } from "svelte";
    import type { WakeOffer, WakePace, WakeStart } from "@workadventure/shared-utils/src/WakeOffer";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { requestChatComposerFocus } from "../../Stores/ChatStore";
    import AppLogo from "../Bricks/Apps/AppLogo.svelte";
    import TopRowAvatar from "../Components/TopRow/TopRowAvatar.svelte";
    import { lastWeekWords, paceWords, useShort, useWords, watchLine } from "../Bricks/WakePace";
    import { IconCheck, IconMessageCircle2 } from "@wa-icons";

    /**
     * What a Brick would do when something arrives in an App, asked for in chat (approved 25 Dec 2026): three steps, and it
     * starts only on "Start watching", once the person has said how often it may be woken (or when it is to look).
     *
     * A card with a pick (approved 26 Dec 2026) says what it looks for and how often the Brick picked to look, with what that
     * takes of their usage: nothing to type, "Start" starts it and "Change" picks another pace.
     */
    export let offerStore: Readable<WakeOffer | undefined>;
    /** The message of this card: what the tap names. */
    export let cardEventId: string;
    export let botName: string;
    export let botPicture: (Readable<string | undefined> & { loading?: Readable<boolean> }) | undefined = undefined;
    export let onStart: (start: WakeStart) => Promise<void>;

    let asking = false;
    let max = "";
    let time = "";
    let sending = false;
    let failed = false;
    let field: HTMLInputElement | undefined;
    let seen: WakeOffer | undefined;
    // The pace picked on the card, over the Brick's own pick; and whether the choices are open
    let chosen: WakePace | undefined;
    let choosing = false;
    // A sent tap waits for the bot server's edit of the card: longer than the bot server waits for the watch to be set up.
    // If none comes, the card lets the person try again
    const EDIT_WAIT_MS = 100_000;

    $: offer = $offerStore;
    $: if (offer !== seen) {
        seen = offer;
        sending = false;
        failed = false;
        choosing = false;
    }
    $: pick = offer?.pick;
    $: pace = chosen !== undefined && pick?.paces.some((one) => one.pace === chosen) ? chosen : pick?.pace;
    $: use = pick?.paces.find((one) => one.pace === pace)?.use;
    // An App that tells us at once takes a most a day; one that is looked at takes a time of day
    $: atOnce = offer?.event !== null;
    $: perDay = /^\s*[1-9]\d{0,8}\s*$/.test(max) ? Number(max) : undefined;
    $: ready = atOnce ? perDay !== undefined : /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
    $: over = offer?.state === "watching" || offer?.state === "unavailable" || offer?.state === "replaced";

    async function start() {
        if (!offer || sending) return;
        if (!offer.pick && !asking) {
            asking = true;
            await tick();
            field?.focus();
            return;
        }
        if (!offer.pick && !ready) {
            field?.focus();
            return;
        }
        sending = true;
        failed = false;
        const tapped = offer;
        const gaveUp = () => {
            sending = false;
            failed = true;
        };
        try {
            await onStart({
                cardEventId,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                ...(offer.pick ? { pace } : atOnce ? { maxPerDay: perDay } : { time }),
            });
            // The answer is the card itself, edited: none in this long means it did not happen
            setTimeout(() => {
                if (offer === tapped) gaveUp();
            }, EDIT_WAIT_MS);
        } catch (error) {
            console.error("Could not send Start watching", error);
            gaveUp();
        }
    }

    const problem = (state: WakeOffer["state"] | undefined) => {
        const words = $LL.chat.brick.wake.problems;
        return state === "no_room"
            ? words.noRoom()
            : state === "too_many"
            ? words.tooMany()
            : state === "too_often"
            ? $LL.chat.brick.wake.cardTooOften()
            : state === "unavailable"
            ? words.unavailable()
            : state === "failed"
            ? words.failed()
            : state === "unsure"
            ? $LL.chat.brick.wake.cardUnsure({ name: botName })
            : state === "replaced"
            ? $LL.chat.brick.wake.cardReplaced()
            : undefined;
    };
</script>

{#if offer}
    <div class="wake-offer mx-3 my-1.5" data-testid="wakeOfferCard">
        {#if pick && choosing}
            <fieldset class="wo-paces" data-testid="wakeOfferPaces">
                <legend>{$LL.chat.brick.wake.howOften()}</legend>
                {#each pick.paces as one (one.pace)}
                    <label class="wo-pace" class:on={one.pace === pace}>
                        <input
                            type="radio"
                            name={`pace-${cardEventId}`}
                            checked={one.pace === pace}
                            on:click={() => {
                                chosen = one.pace;
                                choosing = false;
                            }}
                        />
                        <span>
                            <b>{paceWords(one.pace, $LL)}</b>
                            {#if useShort(one.use, $LL)}<em>{useShort(one.use, $LL)}</em>{/if}
                        </span>
                    </label>
                {/each}
            </fieldset>
            <p class="wo-tell">{$LL.chat.brick.wake.orTell()}</p>
        {:else if pick && pace !== undefined && use}
            <div class="wo-row">
                <AppLogo name={offer.app} logo={offer.logo} size={38} />
                <div class="wo-words">
                    <b dir="auto">{pick.search ? offer.title : $LL.chat.brick.wake.allNew({ app: offer.app })}</b>
                    <span dir="auto">
                        {#if pick.search}{pick.looksFor?.replace(/[.。]+$/, "")}.{/if}
                        {lastWeekWords(pick, $LL, $locale)}{#if pick.search && lastWeekWords(pick, $LL, $locale)}.{/if}
                        {#if pick.search && atOnce}{$LL.chat.brick.wake.leftOutCheck()}{/if}
                    </span>
                </div>
            </div>
            <div class="wo-row wo-picked" data-testid="wakeOfferPace">
                <span class="wo-face">
                    <TopRowAvatar
                        pictureStore={botPicture ?? readable(undefined)}
                        name={botName}
                        size="lg"
                        ring={false}
                    />
                </span>
                <div class="wo-words">
                    <b dir="auto">{watchLine(pace, offer.then, $LL)}</b>
                    <span>{useWords(use, $LL)}</span>
                </div>
            </div>
            <div class="wo-row">
                <span class="wo-disc" aria-hidden="true"><IconMessageCircle2 font-size={19} /></span>
                <div class="wo-words">
                    <b>{$LL.chat.brick.wake.cardHere()}</b>
                    <span>{$LL.chat.brick.wake.cardYes()}</span>
                </div>
            </div>
            <!-- The whole job, exactly as it is stored and will be done: what "Start" agrees to -->
            <div class="wo-whole">
                <span>{$LL.chat.brick.wake.cardJob()}</span>
                <p class="wo-job" dir="auto" data-testid="wakeOfferJob">{offer.words}</p>
            </div>
        {:else}
            <div class="wo-step">
                <div class="wo-rail">
                    <AppLogo name={offer.app} logo={offer.logo} size={38} />
                    <i />
                </div>
                <div class="wo-words">
                    <b dir="auto">{offer.when}</b>
                    <span dir="auto">{$LL.chat.brick.wake.cardFrom({ app: offer.app })}</span>
                </div>
            </div>
            <div class="wo-step">
                <div class="wo-rail">
                    <span class="wo-face">
                        <TopRowAvatar
                            pictureStore={botPicture ?? readable(undefined)}
                            name={botName}
                            size="lg"
                            ring={false}
                        />
                    </span>
                    <i />
                </div>
                <div class="wo-words">
                    <b dir="auto">{offer.then}</b>
                    <span>{atOnce ? $LL.chat.brick.wake.cardFast() : $LL.chat.brick.wake.cardSet()}</span>
                    <!-- The whole job, exactly as it is stored and will be done: what "Start watching" agrees to -->
                    <span class="wo-job-label">{$LL.chat.brick.wake.cardJob()}</span>
                    <p class="wo-job" dir="auto" data-testid="wakeOfferJob">{offer.words}</p>
                </div>
            </div>
            <div class="wo-step last">
                <div class="wo-rail">
                    <span class="wo-disc" aria-hidden="true"><IconMessageCircle2 font-size={19} /></span>
                </div>
                <div class="wo-words">
                    <b>{$LL.chat.brick.wake.cardHere()}</b>
                    <span>{$LL.chat.brick.wake.cardYes()}</span>
                </div>
            </div>
        {/if}

        {#if problem(offer.state) && !sending}
            <p class="wo-problem" role="status" data-testid="wakeOfferProblem">{problem(offer.state)}</p>
        {/if}
        {#if failed}
            <p class="wo-problem" role="status">{$LL.chat.brick.wake.cardUnsure({ name: botName })}</p>
        {/if}

        {#if offer.state === "watching"}
            <p class="wo-done" role="status" data-testid="wakeOfferWatching">
                <IconCheck font-size={16} />{$LL.chat.brick.wake.cardWatching()}
            </p>
        {:else if !over && !choosing}
            {#if asking && !pick}
                <label class="wo-limit">
                    {#if atOnce}
                        <span>{$LL.chat.brick.wake.atMost()}</span>
                        <input
                            bind:this={field}
                            bind:value={max}
                            type="text"
                            inputmode="numeric"
                            autocomplete="off"
                            aria-label={$LL.chat.brick.wake.maxLabel()}
                            data-testid="wakeOfferMax"
                            on:keydown={(event) => event.key === "Enter" && start()}
                        />
                        <span>{$LL.chat.brick.wake.timesADay()}</span>
                    {:else}
                        <span>{$LL.chat.brick.wake.everyDayAt()}</span>
                        <input bind:this={field} bind:value={time} type="time" data-testid="wakeOfferTime" />
                    {/if}
                </label>
            {/if}
            <div class="wo-actions">
                <button
                    type="button"
                    class="u-cta wo-start"
                    disabled={sending || (asking && !ready)}
                    data-testid="wakeOfferStart"
                    on:click={start}>{pick ? $LL.chat.brick.wake.startShort() : $LL.chat.brick.wake.start()}</button
                >
                <button
                    type="button"
                    class="u-cta-secondary wo-change"
                    disabled={sending}
                    data-testid="wakeOfferChange"
                    on:click={() => (pick ? (choosing = true) : requestChatComposerFocus())}
                    >{$LL.chat.brick.wake.change()}</button
                >
            </div>
        {/if}
    </div>
{/if}

<style lang="scss">
    .wake-offer {
        box-sizing: border-box;
        max-width: 340px;
        border-radius: 20px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(167, 139, 250, 0.26);
        padding: 14px;
        text-align: start;
    }
    .wo-step {
        display: flex;
        gap: 12px;
        align-items: stretch;
    }
    .wo-row {
        display: flex;
        gap: 12px;
        align-items: flex-start;
        padding: 6px 0;
    }
    .wo-row > :global(*:first-child) {
        flex: none;
    }
    .wo-row .wo-words {
        padding-bottom: 0;
    }
    .wo-row.wo-picked {
        align-items: center;
        margin: 0 -8px;
        padding: 8px;
        border-radius: 14px;
        border: 1px solid rgba(167, 139, 250, 0.55);
        background: rgba(134, 41, 252, 0.12);
    }
    .wo-whole {
        margin-top: 8px;
        font-size: 13px;
        color: rgba(255, 255, 255, 0.6);
    }
    .wo-whole .wo-job {
        color: #fff;
    }
    .wo-paces {
        margin: 0;
        padding: 0;
        border: 0;
    }
    .wo-paces legend {
        margin: 0 0 10px;
        padding: 0;
        font-size: 15px;
        font-weight: 700;
    }
    .wo-pace {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        margin: 0 0 8px;
        padding: 8px 12px;
        box-sizing: border-box;
        border-radius: 12px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        cursor: pointer;
    }
    .wo-pace.on {
        border-color: rgba(167, 139, 250, 0.9);
        background: rgba(134, 41, 252, 0.18);
    }
    .wo-pace input {
        flex: none;
        margin: 0;
    }
    .wo-pace span {
        display: flex;
        flex-direction: column;
    }
    .wo-pace b {
        font-size: 14px;
        font-weight: 600;
    }
    .wo-pace em {
        font-size: 12px;
        font-style: normal;
        color: rgba(255, 255, 255, 0.6);
    }
    .wo-tell {
        margin: 4px 0 0;
        font-size: 13px;
        color: rgba(255, 255, 255, 0.6);
    }
    .wo-rail {
        display: flex;
        flex-direction: column;
        align-items: center;
        flex: none;
        width: 40px;
    }
    .wo-rail i {
        flex: 1;
        width: 2px;
        min-height: 6px;
        margin: 4px 0;
        background: rgba(167, 139, 250, 0.35);
    }
    .wo-words {
        display: flex;
        flex-direction: column;
        min-width: 0;
        padding-bottom: 14px;
        overflow-wrap: anywhere;
    }
    .wo-step.last .wo-words {
        padding-bottom: 0;
    }
    .wo-words b {
        font-size: 15px;
        line-height: 1.35;
    }
    .wo-words span {
        font-size: 13px;
        color: rgba(255, 255, 255, 0.6);
    }
    .wo-words .wo-job-label {
        margin-top: 8px;
    }
    .wo-job {
        margin: 2px 0 0;
        padding-inline-start: 10px;
        border-inline-start: 2px solid rgba(167, 139, 250, 0.35);
        font-size: 13px;
        line-height: 1.4;
        white-space: pre-wrap;
    }
    .wo-face :global(.top-row-avatar) {
        height: 38px;
        width: 38px;
    }
    .wo-disc {
        display: grid;
        place-items: center;
        width: 38px;
        height: 38px;
        border-radius: 50%;
        background: rgba(134, 41, 252, 0.3);
    }
    .wo-limit {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        margin: 14px 0 0;
        font-size: 14px;
    }
    .wo-limit input {
        width: 5.5rem;
        min-height: 36px;
        box-sizing: border-box;
        margin: 0;
        padding: 0 10px;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        background: rgba(0, 0, 0, 0.25);
        color: inherit;
        font-size: 16px;
        text-align: center;
    }
    .wo-limit input[type="time"] {
        width: 8.5rem;
    }
    .wo-actions {
        display: flex;
        gap: 8px;
        margin-top: 14px;
    }
    .wo-actions button {
        min-height: 40px;
        margin: 0;
        padding: 0 18px;
        border-radius: 999px;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        justify-content: center;
    }
    .wo-actions button:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .wo-start {
        flex: 1;
    }
    .wo-problem {
        margin: 12px 0 0;
        font-size: 13px;
        color: #fbbf24;
    }
    .wo-done {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 14px 0 0;
        font-size: 14px;
        font-weight: 700;
        color: #6ee7a0;
    }
</style>
