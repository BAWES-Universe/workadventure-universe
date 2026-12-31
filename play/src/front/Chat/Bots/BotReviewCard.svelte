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
    import { IconChevronRight, IconFile, IconFileTypeDoc, IconFileTypePdf, IconFileTypeXls, IconLock } from "@wa-icons";

    /**
     * A long file review's card (mock "File handoff", redrawn 25 Dec): while it works, a ring with how far it is, one quiet
     * line and Stop; when it is done, how many files are fine, need a look or were not read, each problem linked to its
     * place. Every number and name is from the card, which the bot server writes from the review's record and updates in place.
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
                ? await actions?.reviewedFile?.(card.file.name, card.file.bytes, messageId, card.file.eventId)
                : undefined;
            if (!file) notHere.set("file");
            else if (!(await openReviewPlace(card, problem, file))) notHere.set("place");
        } catch (error) {
            console.warn("A reviewed file could not be opened", error instanceof Error ? error.name : "error");
            notHere.set("place");
        }
    }

    /** Where a problem is, as words, or nothing when only the file is known. */
    function placeOf(texts: TranslationFunctions, problem: ReviewProblemLine): string | undefined {
        if (problem.page) return texts.chat.reviewCard.page({ page: problem.page });
        if (problem.tab) return texts.chat.reviewCard.tab({ tab: problem.tab });
        return undefined;
    }

    function whereOf(texts: TranslationFunctions, problem: ReviewProblemLine): string {
        const place = placeOf(texts, problem);
        return place ? texts.chat.reviewCard.fileAt({ file: problem.file, place }) : problem.file;
    }

    const iconOf = (name: string) => {
        if (/\.pdf$/i.test(name)) return { icon: IconFileTypePdf, kind: "pdf" };
        if (/\.(xlsx?|xlsm|csv|tsv|ods)$/i.test(name)) return { icon: IconFileTypeXls, kind: "sheet" };
        if (/\.(docx?|odt|rtf)$/i.test(name)) return { icon: IconFileTypeDoc, kind: "doc" };
        return { icon: IconFile, kind: "other" };
    };

    const ARCHIVE_INSIDE = /\.(7z|rar|tar|tgz|gz|bz2|xz)$/i;

    /** The line under a file that was not read: what to send so that it can be. */
    function fixOf(texts: TranslationFunctions, reason: ReviewCantReadReason, name: string, computer: boolean) {
        const words = texts.chat.reviewCard.fix;
        if (reason === "locked") return words.locked();
        if (reason === "too_big") return words.tooBig();
        if (ARCHIVE_INSIDE.test(name)) return words.zip();
        if (reason === "damaged") return words.damaged();
        if (reason === "old_format") {
            if (/\.doc$/i.test(name)) return computer ? words.oldWordComputer() : words.oldWord();
            return computer ? words.oldFormatComputer() : words.oldFormat();
        }
        return words.other();
    }

    /** Whether another copy of a file could be read: then the row offers to send one. */
    const canSendAgain = (reason: ReviewCantReadReason, name: string): boolean =>
        reason !== "other" || ARCHIVE_INSIDE.test(name);

    // "Send" did nothing: files can't go in this chat now, and the card says so
    let cantSend = false;
    function pickFiles() {
        if (mayAct()) cantSend = actions?.pickFiles?.() === false;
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

    /** How far round the ring is, in degrees. */
    const turnOf = (shown: ReviewCard): number =>
        shown.readHere > 0 ? Math.min(360, Math.round((shown.reviewed / shown.readHere) * 360)) : 0;

    // Nothing in the file could be read: the card that counted has no more to do than say what to send instead
    $: nothingReadable = card?.card === "progress" && card.state === "stopped" && card.readHere === 0;
</script>

{#if card}
    <section
        class="card"
        data-testid="botReviewCard"
        data-kind={card.card}
        data-state={card.state}
        aria-label={card.card === "finished" ? $LL.chat.reviewCard.finished() : undefined}
    >
        {#if card.card === "progress" && !nothingReadable}
            <div class="top">
                <div
                    class="dial"
                    role="progressbar"
                    aria-valuemin="0"
                    aria-valuemax={card.readHere}
                    aria-valuenow={card.reviewed}
                    aria-label={$LL.chat.reviewCard.progress({ done: card.reviewed, total: card.readHere })}
                    style="--turn: {turnOf(card)}deg"
                >
                    <span aria-hidden="true" dir="ltr">{`${card.reviewed}/${card.readHere}`}</span>
                </div>
                <div class="g">
                    <h4>
                        {#if card.state === "stopped"}
                            {$LL.chat.reviewCard.notFinished()}
                        {:else if card.state === "finished"}
                            <!-- Seen until the finished card is in the chat, which takes this one's place -->
                            {$LL.chat.reviewCard.finished()}
                        {:else if card.file.archive}
                            {$LL.chat.reviewCard.checking()}
                        {:else}
                            {$LL.chat.reviewCard.checkingOne()}
                        {/if}
                    </h4>
                    <p class="sub">
                        {#if running && card.now}
                            {$LL.chat.reviewCard.reading({ name: card.now })}
                        {:else}
                            <bdi>{card.file.name}</bdi>
                        {/if}
                    </p>
                </div>
            </div>
            {#if card.state === "stopped"}
                {#if card.notYet.length > 0 || card.cantRead.length > 0}
                    <dl class="part">
                        {#if card.notYet.length > 0}
                            <dt>{$LL.chat.reviewCard.notYet()}</dt>
                            <dd>
                                <bdi>{card.notYet.join(", ")}</bdi>
                                {#if card.notYetMore > 0}{$LL.chat.reviewCard.andMore({ count: card.notYetMore })}{/if}
                            </dd>
                        {/if}
                        {#if card.cantRead.length > 0}
                            <dt>{$LL.chat.reviewCard.cantReadHere()}</dt>
                            <dd>{cantReadSummary($LL, card)}</dd>
                        {/if}
                    </dl>
                {/if}
            {:else if card.state === "running"}
                <div class="part foot">
                    <span class="sub g" data-testid="botReviewToLook">
                        {card.toLook > 0
                            ? $LL.chat.reviewCard.toLook({ count: card.toLook })
                            : $LL.chat.reviewCard.nothingYet()}
                    </span>
                    {#if canAct && messageId}
                        <button type="button" class="pill q" disabled={$stopping} on:click={stop}>
                            {$stopping ? $LL.chat.reviewCard.stopping() : $LL.chat.reviewCard.stop()}
                        </button>
                    {/if}
                </div>
                {#if $stopFailed}<p class="note" role="status">{$LL.chat.reviewCard.stopFailed()}</p>{/if}
            {/if}
            {#if card.state === "stopped" && card.ask && canAct}
                <div class="btns">
                    <button
                        type="button"
                        class="pill g1"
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
        {:else if card.card === "finished"}
            <div class="tiles">
                <div class="tile fine">
                    <b>{Math.max(0, card.reviewed - card.flagged)}</b><span>{$LL.chat.reviewCard.tileFine()}</span>
                </div>
                <div class="tile fix"><b>{card.flagged}</b><span>{$LL.chat.reviewCard.tileFix()}</span></div>
                <div class="tile unread">
                    <b>{card.cantRead.length + card.cantReadMore}</b><span>{$LL.chat.reviewCard.tileNotRead()}</span>
                </div>
            </div>
        {/if}
        {#if card.card === "finished" || nothingReadable}
            {#if card.problems.length > 0 || card.cantRead.length > 0}
                <ul class="rows">
                    {#each card.problems as problem, index (index)}
                        {@const file = iconOf(problem.file)}
                        <li data-testid="botReviewProblem">
                            <svelte:element
                                this={canAct ? "button" : "div"}
                                type={canAct ? "button" : undefined}
                                role={canAct ? "button" : undefined}
                                class="row"
                                class:tap={canAct}
                                on:click={() => canAct && open(problem)}
                            >
                                <span class="disc {file.kind}" aria-hidden="true">
                                    <svelte:component this={file.icon} font-size="20" />
                                </span>
                                <span class="g">
                                    <span class="t"><bdi>{problem.text}</bdi></span>
                                    <span class="sub">
                                        <bdi>{whereOf($LL, problem)}</bdi>
                                        {#if problem.onComputer}· {$LL.chat.reviewCard.onComputer()}{/if}
                                    </span>
                                </span>
                                {#if canAct}
                                    <span class="chevron" aria-hidden="true"><IconChevronRight font-size="18" /></span>
                                {/if}
                            </svelte:element>
                        </li>
                    {/each}
                    {#each card.cantRead as entry, index (index)}
                        <li class="row" data-testid="botReviewUnread">
                            <span class="disc other" aria-hidden="true"><IconLock font-size="20" /></span>
                            <span class="g">
                                <span class="t">{$LL.chat.reviewCard.couldNotOpen({ name: entry.name })}</span>
                                <span class="sub">{fixOf($LL, entry.reason, entry.name, card.computer === true)}</span>
                            </span>
                            {#if canAct && actions?.pickFiles && canSendAgain(entry.reason, entry.name)}
                                <button type="button" class="pill q" on:click={pickFiles}>
                                    {$LL.chat.reviewCard.send()}
                                </button>
                            {/if}
                        </li>
                    {/each}
                </ul>
            {/if}
            {#if cantSend}<p class="note" role="status">{$LL.chat.reviewCard.cantSend()}</p>{/if}
            {#if card.cantReadMore > 0}
                <p class="note">{$LL.chat.reviewCard.andMore({ count: card.cantReadMore })}</p>
            {/if}
            {#if card.problemsMore > 0}
                <p class="note">{$LL.chat.reviewCard.moreInNotes({ count: card.problemsMore })}</p>
            {/if}
            {#if card.problemsCounted}
                <p class="note">{$LL.chat.reviewCard.notListed({ count: card.problemsCounted })}</p>
            {/if}
            {#if $notHere}
                <p class="note" role="status">
                    {$notHere === "file" ? $LL.chat.reviewCard.notHere() : $LL.chat.reviewCard.notInFile()}
                </p>
            {/if}
        {/if}
    </section>
{/if}

<style>
    .card {
        width: 340px;
        max-width: calc(100% - 16px);
        margin: 4px 8px 8px;
        padding: 16px;
        border-radius: 20px;
        background: #211d30;
        border: 1px solid rgba(167, 139, 250, 0.26);
        box-shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.7);
        display: flex;
        flex-direction: column;
        gap: 12px;
        color: #eceaf4;
        overflow-wrap: anywhere;
    }
    .g {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    h4,
    .sub,
    .note {
        margin: 0;
    }
    h4 {
        font-family: inherit;
        font-size: 17px;
        font-weight: 700;
        line-height: 1.25;
        letter-spacing: normal;
        text-transform: none;
    }
    .sub {
        font-size: 13.5px;
        line-height: 1.38;
        color: #a9a7bb;
    }
    .top {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .dial {
        flex: none;
        width: 58px;
        height: 58px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        background: conic-gradient(#8f5bff var(--turn), rgba(255, 255, 255, 0.1) 0);
    }
    .dial span {
        width: 46px;
        height: 46px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        background: #211d30;
        font-weight: 700;
        font-size: 14px;
    }
    .part {
        padding-top: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .foot {
        display: flex;
        align-items: center;
        gap: 10px;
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
        min-width: 0;
    }
    .tiles {
        display: flex;
        gap: 8px;
    }
    .tile {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 10px 12px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
    }
    .tile b {
        font-family: "Space Grotesk", sans-serif;
        font-size: 26px;
        line-height: 1;
    }
    .tile span {
        font-size: 13.5px;
        color: #a9a7bb;
    }
    .fine b {
        color: #86efac;
    }
    .fix b {
        color: #ffb27a;
    }
    .unread b {
        color: #c9c4d8;
    }
    .rows {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    .rows > li + li {
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .row {
        display: flex;
        align-items: center;
        gap: 13px;
        width: 100%;
        min-height: 62px;
        padding: 9px 0;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: start;
    }
    .row.tap {
        cursor: pointer;
    }
    .t {
        font-size: 15.5px;
        line-height: 1.25;
        font-weight: 700;
    }
    .disc {
        flex: none;
        width: 36px;
        height: 36px;
        border-radius: 10px;
        display: grid;
        place-items: center;
    }
    .disc.pdf {
        color: #ff8a75;
        background: rgba(255, 138, 117, 0.13);
    }
    .disc.sheet {
        color: #4ade80;
        background: rgba(74, 222, 128, 0.13);
    }
    .disc.doc {
        color: #7dabff;
        background: rgba(125, 171, 255, 0.13);
    }
    .disc.other {
        color: #c9c4d8;
        background: rgba(201, 196, 216, 0.13);
    }
    .chevron {
        flex: none;
        color: rgba(255, 255, 255, 0.5);
    }
    :global([dir="rtl"]) .chevron {
        transform: scaleX(-1);
    }
    .btns {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .pill {
        flex: none;
        min-height: 36px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 13.5px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .pill.q {
        background: rgba(255, 255, 255, 0.1);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
    }
    .pill.g1 {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .pill:disabled {
        opacity: 0.55;
        cursor: default;
    }
    .pill:focus-visible,
    .row.tap:focus-visible {
        outline: 2px solid white;
        outline-offset: 2px;
    }
    .note {
        font-size: 11.5px;
        color: rgba(255, 255, 255, 0.75);
    }
</style>
