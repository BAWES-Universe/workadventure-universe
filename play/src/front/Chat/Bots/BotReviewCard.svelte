<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { get, writable, type Readable } from "svelte/store";
    import type {
        ReviewCantReadReason,
        ReviewCard,
        ReviewProblemLine,
    } from "@workadventure/shared-utils/src/ReviewCard";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import LL from "../../../i18n/i18n-svelte";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "./ReplyCards/replyCardsContext";
    import { openReviewPlace } from "./openReviewPlace";
    import { STEPS_STALE_AFTER_MS } from "./BotSteps";

    /**
     * A long file review's card (mock "File handoff", pictures 1, 3, 4 and 6): what was found, how far the review is (with
     * Stop), or what it found, each problem linked to its place. Every number and name is from the card, which the bot
     * server writes from the review's record and updates in place.
     */
    export let review: Readable<ReviewCard | undefined>;
    /** The message the card is in: a tap on Stop says which card it was. */
    export let messageId: string | undefined = undefined;

    const actions = hasContext(REPLY_CARDS_CONTEXT) ? getContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT) : undefined;
    // A card acts only for the account it was drawn for
    const drawnFor = actions?.accountId() ?? null;

    const stopping = writable(false);
    const stopFailed = writable(false);
    const sending = writable(false);
    const sent = writable(false);
    const sendFailed = writable(false);
    /** Why the last link did not open: the file is not loaded here, or the place in it can't be opened. */
    const notHere = writable<"file" | "place" | undefined>(undefined);

    /**
     * A card still "running" long after it was written is one the bot server never got to end (it stopped mid-review): it reads as not finished, with
     * the two ways on, after as long as a steps line takes to go stale.
     */
    let now = Date.now();
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    function waitForStale(written: ReviewCard | undefined) {
        clearTimeout(staleTimer);
        now = Date.now();
        if (written?.state !== "running" || written.at === undefined) return;
        const left = written.at + STEPS_STALE_AFTER_MS - now;
        if (left >= 0) staleTimer = setTimeout(() => (now = Date.now()), left + 1);
    }
    onDestroy(() => clearTimeout(staleTimer));
    $: waitForStale($review);
    function asShown(written: ReviewCard | undefined, at: number): ReviewCard | undefined {
        if (written?.state !== "running" || written.at === undefined || at - written.at <= STEPS_STALE_AFTER_MS) {
            return written;
        }
        return { ...written, state: "stopped", now: undefined, ask: true };
    }

    $: card = asShown($review, now);
    $: running = card?.state === "running";
    const canAct = actions !== undefined;

    /**
     * A Stop that changed nothing is offered again after this long: 10 s is as long as a person's attention stays on a wait
     * (Nielsen, "Response Times: The 3 Important Limits").
     */
    const STOP_WAIT_MS = 10_000;
    let stopWait: ReturnType<typeof setTimeout> | undefined;
    onDestroy(() => clearTimeout(stopWait));

    const mayAct = (): boolean => actions !== undefined && actions.usable() && actions.accountId() === drawnFor;

    async function stop() {
        if (get(stopping) || !card || !messageId) return;
        stopFailed.set(false);
        if (!mayAct() || !actions?.stopReview) {
            stopFailed.set(true);
            return;
        }
        stopping.set(true);
        stopWait = setTimeout(() => {
            stopping.set(false);
            stopFailed.set(true);
        }, STOP_WAIT_MS);
        try {
            await actions.stopReview(card.review, messageId);
        } catch (error) {
            console.warn("A review could not be stopped", error instanceof Error ? error.name : "error");
            clearTimeout(stopWait);
            stopping.set(false);
            stopFailed.set(true);
        }
    }

    /** "Continue review" and "Report so far" go as the person's own words, like a tap on any card. */
    async function say(words: string) {
        if (get(sending) || get(sent)) return;
        sendFailed.set(false);
        if (!mayAct() || !actions) {
            sendFailed.set(true);
            return;
        }
        sending.set(true);
        try {
            await actions.send(words);
            sent.set(true);
        } catch (error) {
            console.warn("A card's choice could not be sent", error instanceof Error ? error.name : "error");
            sendFailed.set(true);
        } finally {
            sending.set(false);
        }
    }

    async function open(problem: ReviewProblemLine) {
        if (!card) return;
        notHere.set(undefined);
        try {
            const file = mayAct()
                ? await actions?.reviewedFile?.(card.file.name, card.file.bytes, messageId)
                : undefined;
            if (!file) notHere.set("file");
            else if (!(await openReviewPlace(card, problem, file))) notHere.set("place");
        } catch (error) {
            console.warn("A reviewed file could not be opened", error instanceof Error ? error.name : "error");
            notHere.set("place");
        }
    }

    function placeOf(texts: TranslationFunctions, problem: ReviewProblemLine): string {
        if (problem.page) return texts.chat.reviewCard.page({ page: problem.page });
        if (problem.tab) return texts.chat.reviewCard.tab({ tab: problem.tab });
        return texts.chat.reviewCard.openFile();
    }

    /** The line under a file that cannot be read: why, and what to do. */
    function whyLong(texts: TranslationFunctions, reason: ReviewCantReadReason, name: string, computer: boolean) {
        const words = texts.chat.reviewCard.why;
        if (reason === "locked") return words.locked();
        if (reason === "old_format") {
            if (/\.doc$/i.test(name)) return computer ? words.oldWordComputer() : words.oldWord();
            return computer ? words.oldFormatComputer() : words.oldFormat();
        }
        if (reason === "too_big") return words.tooBig();
        if (reason === "damaged") return words.damaged();
        return words.other();
    }

    function whyShort(texts: TranslationFunctions, reason: ReviewCantReadReason, name: string): string {
        const words = texts.chat.reviewCard.reason;
        if (reason === "locked") return words.locked();
        if (reason === "old_format") return /\.doc$/i.test(name) ? words.oldWord() : words.oldFormat();
        if (reason === "too_big") return words.tooBig();
        if (reason === "damaged") return words.damaged();
        return words.other();
    }

    function cantReadSummary(texts: TranslationFunctions, shown: ReviewCard): string {
        return texts.chat.reviewCard.cantReadCount({
            count: shown.cantRead.length + shown.cantReadMore,
            reasons: [...new Set(shown.cantRead.map((entry) => whyShort(texts, entry.reason, entry.name)))].join(", "),
        });
    }

    const meterOf = (shown: ReviewCard): number =>
        shown.readHere > 0 ? Math.min(100, Math.round((shown.reviewed / shown.readHere) * 100)) : 0;
</script>

{#if card}
    <section class="card" data-testid="botReviewCard" data-kind={card.card} data-state={card.state}>
        {#if card.card === "found"}
            <h4><span aria-hidden="true">{card.file.archive ? "📦" : "📄"}</span><bdi>{card.file.name}</bdi></h4>
            <dl>
                <dt>{$LL.chat.reviewCard.found()}</dt>
                <dd>{$LL.chat.reviewCard.files({ count: card.found })}</dd>
                <dt>{$LL.chat.reviewCard.readHere()}</dt>
                <dd>{$LL.chat.reviewCard.files({ count: card.readHere })}</dd>
                <dt>{$LL.chat.reviewCard.reviewed()}</dt>
                <dd>
                    {running && card.reviewed === 0
                        ? $LL.chat.reviewCard.startingNow({ done: card.reviewed, total: card.readHere })
                        : $LL.chat.reviewCard.of({ done: card.reviewed, total: card.readHere })}
                </dd>
            </dl>
            {#if card.cantRead.length > 0}
                <ul class="miss">
                    {#each card.cantRead as entry, index (index)}
                        <li>
                            <span class="dot" aria-hidden="true" /><b><bdi>{entry.name}</bdi></b> ·
                            {whyLong($LL, entry.reason, entry.name, card.computer === true)}
                        </li>
                    {/each}
                    {#if card.cantReadMore > 0}<li>{$LL.chat.reviewCard.andMore({ count: card.cantReadMore })}</li>{/if}
                </ul>
            {/if}
        {:else if card.card === "finished"}
            <h4><span aria-hidden="true">✓</span>{$LL.chat.reviewCard.finished()}</h4>
            <dl>
                <dt>{$LL.chat.reviewCard.reviewed()}</dt>
                <dd>{$LL.chat.reviewCard.of({ done: card.reviewed, total: card.found })}</dd>
                {#if card.cantRead.length > 0}
                    <dt>{$LL.chat.reviewCard.notChecked()}</dt>
                    <dd class="plain">
                        {#each card.cantRead as entry, index (index)}
                            <span class="line"><bdi>{entry.name}</bdi> · {whyShort($LL, entry.reason, entry.name)}</span
                            >
                        {/each}
                        {#if card.cantReadMore > 0}
                            <span class="line">{$LL.chat.reviewCard.andMore({ count: card.cantReadMore })}</span>
                        {/if}
                    </dd>
                {/if}
            </dl>
            {#if card.problems.length > 0 || card.problemsMore > 0 || card.problemsCounted}
                <ul class="miss">
                    {#each card.problems as problem, index (index)}
                        <li data-testid="botReviewProblem">
                            • <bdi>{problem.file}</bdi> · <bdi>{problem.text}</bdi> ·
                            {#if canAct}
                                <button
                                    type="button"
                                    class="lnk"
                                    aria-label={$LL.chat.reviewCard.openLabel({
                                        file: problem.file,
                                        place: placeOf($LL, problem),
                                    })}
                                    on:click={() => open(problem)}>{placeOf($LL, problem)}</button
                                >
                            {:else}
                                <span>{placeOf($LL, problem)}</span>
                            {/if}
                            {#if problem.onComputer}· {$LL.chat.reviewCard.onComputer()}{/if}
                        </li>
                    {/each}
                    {#if card.problemsMore > 0}
                        <li>{$LL.chat.reviewCard.moreInNotes({ count: card.problemsMore })}</li>
                    {/if}
                    {#if card.problemsCounted}
                        <li>{$LL.chat.reviewCard.notListed({ count: card.problemsCounted })}</li>
                    {/if}
                </ul>
            {/if}
            {#if $notHere}
                <p class="note" role="status">
                    {$notHere === "file" ? $LL.chat.reviewCard.notHere() : $LL.chat.reviewCard.notInFile()}
                </p>
            {/if}
        {:else}
            <h4>
                {#if card.state === "stopped"}
                    <span aria-hidden="true">⏸</span>{$LL.chat.reviewCard.notFinished()}
                {:else if card.state === "finished"}
                    <span aria-hidden="true">✓</span><span
                        >{$LL.chat.reviewCard.reviewedName({ name: card.file.name })}</span
                    >
                {:else}
                    <span>{$LL.chat.reviewCard.reviewing({ name: card.file.name })}</span>
                {/if}
            </h4>
            {#if card.state === "stopped"}
                <dl>
                    <dt>{$LL.chat.reviewCard.reviewed()}</dt>
                    <dd>{$LL.chat.reviewCard.of({ done: card.reviewed, total: card.readHere })}</dd>
                    {#if card.notYet.length > 0}
                        <dt>{$LL.chat.reviewCard.notYet()}</dt>
                        <dd class="plain">
                            <bdi>{card.notYet.join(", ")}</bdi>
                            {#if card.notYetMore > 0}{$LL.chat.reviewCard.andMore({ count: card.notYetMore })}{/if}
                        </dd>
                    {/if}
                    {#if card.cantRead.length > 0}
                        <dt>{$LL.chat.reviewCard.cantReadHere()}</dt>
                        <dd class="plain">{cantReadSummary($LL, card)}</dd>
                    {/if}
                </dl>
            {:else}
                <div
                    class="meter"
                    role="progressbar"
                    aria-valuemin="0"
                    aria-valuemax={card.readHere}
                    aria-valuenow={card.reviewed}
                    aria-label={$LL.chat.reviewCard.progress({ done: card.reviewed, total: card.readHere })}
                >
                    <i style="width: {meterOf(card)}%" />
                </div>
                <p class="ln">
                    {running
                        ? $LL.chat.reviewCard.progress({ done: card.reviewed, total: card.readHere })
                        : $LL.chat.reviewCard.progressDone({ done: card.reviewed, total: card.readHere })}
                </p>
                {#if running && card.now}
                    <p class="ln quiet">{$LL.chat.reviewCard.now({ name: card.now })}</p>
                {/if}
            {/if}
            {#if running && canAct && messageId}
                <div class="btns">
                    <button type="button" class="pill q" disabled={$stopping} on:click={stop}>
                        {$stopping ? $LL.chat.reviewCard.stopping() : $LL.chat.reviewCard.stop()}
                    </button>
                </div>
                {#if $stopFailed}<p class="note" role="status">{$LL.chat.reviewCard.stopFailed()}</p>{/if}
            {:else if card.state === "stopped" && card.ask && canAct}
                <div class="btns">
                    <button
                        type="button"
                        class="pill g"
                        disabled={$sending || $sent}
                        on:click={() => say($LL.chat.reviewCard.continueReview())}
                    >
                        {$LL.chat.reviewCard.continueReview()}
                    </button>
                    <button
                        type="button"
                        class="pill q"
                        disabled={$sending || $sent}
                        on:click={() => say($LL.chat.reviewCard.reportSoFar())}
                    >
                        {$LL.chat.reviewCard.reportSoFar()}
                    </button>
                </div>
                {#if $sendFailed}<p class="note" role="status">{$LL.chat.replyCards.failed()}</p>{/if}
            {/if}
        {/if}
    </section>
{/if}

<style>
    .card {
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 4px 8px 8px;
        padding: 11px 12px;
        border-radius: 16px;
        background: rgba(10, 9, 24, 0.72);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.3);
        display: flex;
        flex-direction: column;
        gap: 7px;
        color: #eceaf4;
    }
    h4 {
        margin: 0;
        font-size: 14px;
        display: flex;
        gap: 8px;
        align-items: center;
        overflow-wrap: anywhere;
    }
    dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 3px 10px;
        margin: 0;
        font-size: 13px;
    }
    dt {
        color: #a9a7bb;
    }
    dd {
        margin: 0;
        font-weight: 700;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    dd.plain {
        font-weight: 400;
    }
    .line {
        display: block;
    }
    .miss {
        list-style: none;
        margin: 0;
        padding: 7px 0 0;
        border-top: 1px solid #2d2b40;
        font-size: 12.5px;
        color: #cfcde0;
        overflow-wrap: anywhere;
    }
    .miss li {
        margin: 3px 0;
    }
    .dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        margin-inline-end: 4px;
        border-radius: 50%;
        background: #f5c26b;
    }
    .lnk {
        /* A tap area of at least 24 x 24 CSS px (WCAG 2.2, 2.5.8) */
        min-height: 24px;
        min-width: 24px;
        padding: 0;
        border: 0;
        background: transparent;
        color: #c7b3ff;
        text-decoration: underline;
        font: inherit;
        cursor: pointer;
    }
    .meter {
        height: 6px;
        border-radius: 9px;
        background: #2d2b40;
        overflow: hidden;
    }
    .meter i {
        display: block;
        height: 100%;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .ln {
        margin: 0;
        font-size: 13px;
        color: #d4d2e2;
        overflow-wrap: anywhere;
    }
    .ln.quiet {
        color: #a9a7bb;
    }
    .btns {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .pill {
        min-height: 38px;
        padding: 0 13px;
        border: 0;
        border-radius: 999px;
        font-size: 13px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .pill.q {
        background: rgba(255, 255, 255, 0.1);
    }
    .pill.g {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .pill:disabled {
        opacity: 0.55;
        cursor: default;
    }
    .pill:focus-visible,
    .lnk:focus-visible {
        outline: 2px solid white;
        outline-offset: 2px;
    }
    .note {
        margin: 0;
        font-size: 11.5px;
        color: rgba(255, 255, 255, 0.75);
    }
</style>
