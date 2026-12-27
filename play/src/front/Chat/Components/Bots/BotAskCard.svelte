<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import {
        askGlance,
        askGrant,
        cardAccount,
        endedAsk,
        closesSoon,
        isolate,
        knowsOneAccount,
        looksLikeData,
        type BotAsk,
        type BotAskApp,
        type BotAskDecision,
        type BotAskTap,
    } from "../../Bots/BotAsk";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { loadMyApps, myAppsFailed, myAppsStore } from "../../Bricks/Apps/AppsStore";
    import { KEEP_OUT_OF_RECORDINGS } from "../../../Administration/AnalyticsPrivacy";
    import BotAskWords from "./BotAskWords.svelte";
    import {
        IconAlertTriangle,
        IconCheck,
        IconChevronDown,
        IconChevronLeft,
        IconChevronRight,
        IconChevronUp,
        IconClock,
        IconLock,
        IconX,
    } from "@wa-icons";

    /**
     * A bot's card that waits for one answer before it changes, deletes or sends something (#1657, mock 3). Pinned above
     * the message box while it waits (docked), then drawn in the chat as it ended. Options only: what the person types
     * in the chat while it waits is their answer instead, and the bot server decides what that means.
     */
    export let ask: BotAsk;
    /** The bot's name, for the lines about what it asks and could not confirm. */
    export let botName: string;
    /** The Brick that asks, to find the card's account among the person's own Apps. */
    export let botId: string | undefined = undefined;
    /** The time now, so the card can say it closes soon or has closed. */
    export let now = Date.now();
    /** Pinned above the message box while it waits, with a close button, instead of sitting in the chat. */
    export let docked = false;
    /** The small line over a pinned card's title, when it is not an answer the bot waits for: "Brick suggests" (#1995). */
    export let headLine: string | undefined = undefined;
    /** When more than one card waits: which one this is. */
    export let position: { at: number; total: number } | undefined = undefined;
    /** Another waiting card that closes within a minute, so its warning is not hidden behind this one. */
    export let queuedClosingSoon: { at: number; total: number } | undefined = undefined;
    /**
     * A short chat (a phone's half-height sheet): a small card with the card's own buttons. "See all" raises the sheet to
     * the full card. Where the small card can't show whole, a slim bar with Open takes its place, and a card that says who
     * gets something, how much or whose account opens the full one by itself. A menu (`ask.menu`) is only ever the bar.
     * Whose account is left out where the person's Apps show they have only that one of the App (`knowsOneAccount`): a list
     * read before counts for the card's first moment, after that only a read made for this card.
     * A pinned card that waits names the account's address too, where the viewer's own App gives one (`cardAccount`): only
     * from a read made for this card, so an account since replaced is never named.
     */
    export let compact = false;
    /** Sends a tap. Resolves false when it could not be sent. */
    export let onTap: (ask: BotAsk, tap: BotAskTap) => Promise<boolean> = () => Promise.resolve(false);
    export let onPrevious: () => void = () => undefined;
    export let onNext: () => void = () => undefined;
    export let onShowQueued: () => void = () => undefined;
    export let onOpen: () => void = () => undefined;
    /**
     * Opens what the Brick may do with the card's App (game "Ask, Do, Ignore" for Bricks). Given only for a card of the viewer's
     * own Brick; the quiet link under the buttons shows while the card waits.
     */
    export let onOpenApp: ((app: BotAskApp) => void) | undefined = undefined;

    // A new card, or the same card after the bot server changed it, starts folded and ready for a tap
    let showAll = false;
    // A question card that lets more than one choice tick: the ids ticked so far
    let ticked: string[] = [];
    let sending = false;
    let failed = false;
    let seen: BotAsk | undefined;
    // A sent tap waits for the bot server's edit of the card. If none comes (the bot is resting, the tap was refused),
    // the card lets the person try again rather than staying shut.
    const EDIT_WAIT_MS = 10_000;
    // A pinned card that has just appeared or changed to another one, whose buttons move as "say yes", an answer or a row
    // comes or goes, takes no tap for a moment: the tap was meant for what was there before
    const CHANGED_WAIT_MS = 500;
    let deafUntil = 0;
    let editTimer: ReturnType<typeof setTimeout> | undefined;
    onDestroy(() => clearTimeout(editTimer));
    const answersOf = (card: BotAsk) =>
        JSON.stringify([card.options.map((option) => option.id), card.question?.choices.map((choice) => choice.id)]);
    $: if (ask !== seen) {
        if (
            docked &&
            (!seen ||
                seen.id !== ask.id ||
                !seen.sayYes !== !ask.sayYes ||
                !seen.needsTap !== !ask.needsTap ||
                answersOf(seen) !== answersOf(ask))
        )
            deafUntil = Date.now() + CHANGED_WAIT_MS;
        seen = ask;
        clearTimeout(editTimer);
        // Folded unless the card says its lines are what the person decides on, or the person asked to see all of it
        showAll = ask.unfolded === true || openedAll === ask.id;
        ticked = [];
        sending = false;
        failed = false;
    }

    // The small card on a phone, and whether it can't show whole there (then the slim bar with Open is drawn)
    $: small = compact && docked && open && !ask.menu;
    let tight = false;
    // One of the lines kept to one row does not fit it, so "See all" is offered
    let cut = false;
    // The account line came onto the small card after it was drawn: as words that grow, for the next measure
    let lineCame = false;
    let box: HTMLElement | undefined;
    // What the card has to fit in: the message list's height and its own, the same whichever way it is drawn
    let room = "";
    let openedAll: string | undefined;
    // A card that says who or how much opens by itself when it can't show whole at its first look, when what it says has
    // changed since the last one, or when its words grow there before the full card was ever on show. Not when the person
    // lowers the sheet or the room shrinks, and its revision alone changes nothing.
    const lookedAt = new Map<string, string>();
    const shownFull = new Set<string>();
    const lastPay = new Map<string, BotAsk["pay"]>();
    let turn = 0;

    /** What a card says. Its who and how much line going away, as "say yes" does, is nothing new; a different one is. */
    function factsOf(card: BotAsk, pay: BotAsk["pay"], address: string | undefined): string {
        const kept = pay ?? lastPay.get(card.id);
        lastPay.set(card.id, kept);
        return JSON.stringify([card.id, card.title, card.actsAs, address, card.lines, kept]);
    }

    function sawFull(card: BotAsk, pay: BotAsk["pay"], address: string | undefined) {
        const facts = factsOf(card, pay, address);
        lookedAt.set(card.id, facts);
        shownFull.add(facts);
    }

    const roomFor = (node: HTMLElement) =>
        `${node.offsetWidth} ${
            (node.parentElement?.querySelector<HTMLElement>("[data-chat-messages]")?.clientHeight ?? 0) +
            node.offsetHeight
        }`;

    async function measure(grew = false) {
        const mine = ++turn;
        // Not inside the update that asked for this: the small card is drawn again first, to be measured as it is
        await tick();
        if (mine !== turn || !small) return;
        tight = false;
        cut = false;
        await tick();
        if (mine !== turn || !box) return;
        grew ||= lineCame;
        lineCame = false;
        cut = [...box.querySelectorAll<HTMLElement>("[data-cut]")].some((el) => el.scrollWidth > el.clientWidth);
        await tick();
        if (mine !== turn || !box) return;
        room = roomFor(box);
        const tall = box.scrollHeight > box.clientHeight + 1;
        // Where the account line alone may be too much and is not settled yet, the card waits as it is, taking no tap,
        // and is looked at again once the line is settled
        if (tall && settling && !(askGlance(shown, true).essential && tallWithoutLine(box))) {
            lineCame ||= grew;
            return;
        }
        tight = tall;
        const facts = factsOf(ask, glance.pay, account);
        const news = lookedAt.get(ask.id) !== facts;
        lookedAt.set(ask.id, facts);
        if (tight && (news || (grew && !shownFull.has(facts))) && glance.essential) {
            shownFull.add(facts);
            openFull();
        }
    }

    function tallWithoutLine(card: HTMLElement): boolean {
        const line = card.querySelector<HTMLElement>('[data-testid="botAskActs"]');
        line?.style.setProperty("display", "none");
        const tall = card.scrollHeight > card.clientHeight + 1;
        line?.style.removeProperty("display");
        return tall;
    }

    /** Measures again when the room for the card changes: the sheet moved, the keyboard opened, the message box grew. */
    function fits(node: HTMLElement, held: string) {
        box = node;
        holding(held);
        const again = () => {
            if (!small) return;
            // Cut although the room is the same: its words grew (a font arriving, a new line)
            const grew = roomFor(node) === room && !tight && node.scrollHeight > node.clientHeight + 1;
            if (grew || roomFor(node) !== room) measure(grew).catch((e) => console.error(e));
        };
        const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(again);
        observer?.observe(node);
        const list = node.parentElement?.querySelector("[data-chat-messages]");
        if (list) observer?.observe(list);
        document.fonts?.addEventListener("loadingdone", again);
        return {
            update: holding,
            destroy: () => {
                observer?.disconnect();
                document.fonts?.removeEventListener("loadingdone", again);
            },
        };
    }

    /** "See all", "Open", or by itself: the sheet rises to the full card, with every line showing. */
    function openFull() {
        openedAll = ask.id;
        if (shown.lines.length > 0) showAll = true;
        onOpen();
    }

    // The buttons move as the small card, the slim bar and the full card take each other's place: no tap for a moment. A
    // menu is only ever the bar on a short chat, so a double tap on Open picks nothing as the sheet rises
    $: drawn = !docked || !open ? "" : !compact ? "full" : ask.menu || tight ? "bar" : "small";
    $: if (drawn === "full") sawFull(ask, glance.pay, account);
    let wasDrawn = "";
    $: if (drawn !== wasDrawn) {
        if (wasDrawn && drawn) deafUntil = Date.now() + CHANGED_WAIT_MS;
        wasDrawn = drawn;
    }

    $: shown = endedAsk(ask, now);
    $: answer = shown.answer;
    $: open = !answer;
    $: soon = open && closesSoon(shown, now);
    // The order a person reads them in: the action first, then allow more, then "don't"
    const ORDER: BotAskDecision[] = ["approve", "approveAndRemember", "decline"];
    $: options = [...shown.options].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    $: picked = answer?.option ? shown.options.find((option) => option.id === answer?.option) : undefined;
    // Folded, each line keeps to two lines; there is more to show when there are more than three lines or a long one
    $: expandable = shown.lines.length > 3 || shown.lines.some((line) => line.text.length > 90);
    $: shownLines = showAll ? shown.lines : shown.lines.slice(0, 3);
    $: app = shown.checkAt?.label ?? $LL.chat.botAsk.theApp();
    $: glance = askGlance(shown, oneAccount);
    $: seeAll = glance.more || cut;
    // The small card puts "don't" and the action side by side; a third answer ("allow more") has its own row above them
    $: pair = ["decline", "approve"].flatMap((id) => options.filter((option) => option.id === id));
    // A question card (#1661): choices instead of options, and what the person types or says counts as the answer
    $: question = shown.question;
    $: pickedNames =
        question && answer?.picked
            ? question.choices.filter((choice) => answer?.picked?.includes(choice.id)).map((choice) => choice.label)
            : [];
    $: pickedText = listOf(pickedNames, $locale);

    // Their Apps are read once for each card the small card draws, behind any read already on its way. Until that ends,
    // what was read before may leave the account line out only while the card takes no tap; then it is "late" and the
    // line shows. "done": the read has ended.
    const readFor = new Set<string>();
    let reads = new Map<string, "late" | "done">();
    $: if ((small || (docked && open && !!askGrant(ask))) && ask.actsAs && !readFor.has(ask.id)) {
        readFor.add(ask.id);
        readApps(ask.id);
    }

    function readApps(id: string) {
        setTimeout(() => {
            if (!reads.has(id)) reads = reads.set(id, "late");
        }, CHANGED_WAIT_MS);
        deafUntil = Math.max(deafUntil, Date.now() + CHANGED_WAIT_MS);
        loadMyApps(true)
            .then(() => (reads = reads.set(id, "done")))
            .catch((e) => console.error(e));
    }
    // Whether the line stays is still open
    $: settling = !!ask.actsAs && !!(ask.app?.botId ?? botId) && !reads.has(ask.id);
    // Not known, not read in time, or the last read failed: the small card says whose account it uses
    $: oneAccount = reads.get(ask.id) !== "late" && !$myAppsFailed && knowsOneAccount(shown, botId, $myAppsStore);
    // The account's address, once the read made for this card has ended: never one read before, nor after a failed read
    $: account =
        docked && open && reads.get(ask.id) === "done" && !$myAppsFailed
            ? cardAccount(shown, botId, $myAppsStore)
            : undefined;
    // The line leaving, coming or saying more moves what is on the small card: no tap for a moment
    let lineWas: { id: string; one: boolean; account: string | undefined } | undefined;
    $: {
        if (lineWas?.id !== ask.id) lineCame = false;
        else {
            const moved = lineWas.one !== oneAccount || (!oneAccount && lineWas.account !== account);
            if (moved) lineCame = !oneAccount;
            // The full card always has the line, so there any other account named is a change
            if (drawn === "small" ? moved : drawn === "full" && lineWas.account !== account)
                deafUntil = Date.now() + CHANGED_WAIT_MS;
        }
        lineWas = { id: ask.id, one: oneAccount, account };
    }

    // The rows of a pinned card that come and go: each shifts what is under the finger either way, so no tap for a moment.
    // "Only you see this" and the App link are on the full card alone, under its buttons.
    $: rows =
        docked && open
            ? [
                  !!queuedClosingSoon,
                  soon,
                  failed,
                  !!shown.notReviewed,
                  !compact && !!shown.private,
                  !compact && !question && !!shown.app && !!onOpenApp,
              ]
            : [];
    let rowsWere: boolean[] = [];
    $: {
        if (rows.some((on, i) => on !== rowsWere[i])) deafUntil = Date.now() + CHANGED_WAIT_MS;
        rowsWere = rows;
    }

    // Anything that changes what the small card holds: it is measured again once drawn
    $: holds = small
        ? JSON.stringify([
              shown,
              oneAccount,
              account,
              settling,
              failed,
              soon,
              !!queuedClosingSoon,
              position?.total,
              headLine,
              $locale,
          ])
        : "";
    let heldBefore = "";
    function holding(now: string) {
        if (now === heldBefore) return;
        heldBefore = now;
        if (now) measure().catch((e) => console.error(e));
    }
    $: if (!small) {
        turn += 1;
        tight = false;
        room = "";
        heldBefore = "";
    }

    // A pinned card's buttons also move for things outside it (a row or card under it comes or goes, the message box
    // grows, the keyboard opens) and, on a card tall enough to scroll, as its own words change. So where they are is
    // looked at when something there changes, and again at a tap: if they have moved, no tap for a moment.
    let pinned: HTMLElement | undefined;
    let wasAt: number[] | undefined;

    function look() {
        if (!pinned) return;
        const card = pinned.getBoundingClientRect();
        // The card on screen, then each button inside it: the person's own scrolling of a tall card changes neither
        const at = [
            card.left - (window.visualViewport?.offsetLeft ?? 0),
            card.top - (window.visualViewport?.offsetTop ?? 0),
            pinned.scrollHeight,
        ];
        // "See all" lies over the facts and answers nothing; it comes and goes as the small card is measured
        for (const button of pinned.querySelectorAll("button:not(.ask-cover), a[href]")) {
            const box = button.getBoundingClientRect();
            at.push(box.left - card.left, box.top - card.top + (pinned?.scrollTop ?? 0));
        }
        // Under a pixel is no move; the old place is kept, so a slow slide still adds up
        if (wasAt?.length === at.length && at.every((value, i) => Math.abs(value - (wasAt?.[i] ?? 0)) <= 1)) return;
        if (wasAt) deafUntil = Date.now() + CHANGED_WAIT_MS;
        wasAt = at;
    }

    /** Looks at the pinned card's buttons whenever the card, or what shares its column, changes or ends a slide. */
    function stays(node: HTMLElement) {
        if (!docked) return {};
        pinned = node;
        const column = node.parentElement;
        const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(look);
        const watchSizes = () => [column, ...(column?.children ?? [])].forEach((el) => el && sizes?.observe(el));
        const changes = new MutationObserver(() => {
            watchSizes();
            look();
        });
        if (column) changes.observe(column, { childList: true });
        changes.observe(node, { childList: true, subtree: true, characterData: true });
        watchSizes();
        // A slide changes no size, so it is looked at as it ends
        const events: [EventTarget | null | undefined, string][] = [
            [document, "transitionend"],
            [document, "animationend"],
            [window, "resize"],
            [window.visualViewport, "resize"],
            [window.visualViewport, "scroll"],
        ];
        events.forEach(([from, name]) => from?.addEventListener(name, look, true));
        look();
        return {
            destroy: () => {
                sizes?.disconnect();
                changes.disconnect();
                events.forEach(([from, name]) => from?.removeEventListener(name, look, true));
                if (pinned === node) pinned = undefined;
            },
        };
    }

    function listOf(names: string[], language: string): string {
        if (names.length < 2 || typeof Intl === "undefined" || !Intl.ListFormat) return names.join(", ");
        return new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(names);
    }

    /** One tap on a choice: a single choice is the answer; with more than one allowed it ticks, and Continue sends them. */
    function choose(id: string) {
        look();
        if (!question || Date.now() < deafUntil) return;
        if (!question.multiple) return tap({ action: "pick", choices: [id] });
        ticked = ticked.includes(id) ? ticked.filter((other) => other !== id) : [...ticked, id];
    }

    /** The ticked choices in the order they are shown, so what is sent never depends on the order they were ticked in. */
    $: tickedInOrder = question
        ? question.choices.filter((choice) => ticked.includes(choice.id)).map((choice) => choice.id)
        : [];

    function tap(action: BotAskTap) {
        look();
        if (sending || Date.now() < deafUntil) return;
        sending = true;
        failed = false;
        const tapped = ask;
        onTap(tapped, action)
            .then((sent) => {
                // A sent tap waits for the bot server's edit of the card, which brings a new card in; a failed one can be retried
                if (tapped !== ask) return;
                if (!sent) {
                    sending = false;
                    failed = true;
                    return;
                }
                editTimer = setTimeout(() => {
                    sending = false;
                    failed = true;
                }, EDIT_WAIT_MS);
            })
            .catch(() => {
                sending = false;
                failed = true;
            });
    }
</script>

{#if (small && tight) || (compact && docked && open && ask.menu)}
    <div class="ask ask-bar mx-4 flex items-center" data-testid="botAskBar" use:fits={holds} use:stays>
        <div class="flex min-w-0 flex-1 flex-col">
            <span class="ask-from"
                ><BotAskWords text={headLine ?? $LL.chat.botAsk.needsAnswer({ name: isolate(botName) })} /></span
            >
            <!-- As wide as its words, at the card's start: a long title is then cut at its own end, whatever its language -->
            <b class="ask-title max-w-full self-start"><bdi class="block truncate">{shown.title}</bdi></b>
            {#if (shown.sayYes || shown.needsTap) && shown.pay}
                <!-- Who and how much: never cut -->
                <span class="ask-key" data-testid="botAskPay">
                    {#if shown.pay.request}<span>{$LL.chat.botAsk.moneyRequest()}</span><span>·</span>{/if}
                    {#if shown.pay.who}<bdi>{shown.pay.who}</bdi><span>·</span>{/if}
                    <bdi class="ask-amount">{shown.pay.amount}</bdi>
                </span>
            {/if}
            {#if shown.sayYes}
                <span class="ask-say truncate" data-testid="botAskSayYes">{$LL.chat.botAsk.sayYesOrTap()}</span>
            {/if}
            {#if failed && !ask.menu}
                <span class="ask-warn" role="status" data-testid="botAskSendFailed"
                    ><IconAlertTriangle />{$LL.chat.botAsk.sendFailed()}</span
                >
            {/if}
        </div>
        {#if position && position.total > 1}
            <span class="ask-acts flex-none">{$LL.chat.botAsk.pager({ at: position.at, total: position.total })}</span>
        {/if}
        <button type="button" class="ask-option main ask-open" data-testid="botAskOpen" on:click={openFull}>
            {$LL.chat.botAsk.open()}
        </button>
    </div>
{:else if small}
    <!-- The small card: the card's own head, facts and buttons. Anything else is one "See all" away, in the full card. -->
    <div class="ask ask-mini docked mx-4 flex flex-col" data-testid="botAskMini" use:fits={holds} use:stays>
        <div class="ask-head">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="ask-from"
                    ><BotAskWords text={headLine ?? $LL.chat.botAsk.needsAnswer({ name: isolate(botName) })} /></span
                >
                <b class="ask-title"><bdi>{shown.title}</bdi></b>
                {#if shown.actsAs && !oneAccount}
                    <span class="ask-acts {account ? KEEP_OUT_OF_RECORDINGS : ''}" data-testid="botAskActs"
                        ><BotAskWords
                            text={account
                                ? $LL.chat.botAsk.accountFrom({ account: isolate(account), app: isolate(shown.actsAs) })
                                : $LL.chat.botAsk.usesAccount({ account: isolate(shown.actsAs) })}
                        /></span
                    >
                {/if}
            </div>
            {#if position && position.total > 1}
                <div class="ask-pager">
                    <button
                        type="button"
                        class="ask-icon"
                        aria-label={$LL.chat.botAsk.previousCard()}
                        disabled={position.at === 1}
                        data-testid="botAskPrevious"
                        on:click={onPrevious}><IconChevronLeft class="rtl:-scale-x-100" /></button
                    >
                    <span>{$LL.chat.botAsk.pager({ at: position.at, total: position.total })}</span>
                    <button
                        type="button"
                        class="ask-icon"
                        aria-label={$LL.chat.botAsk.nextCard()}
                        disabled={position.at === position.total}
                        data-testid="botAskNext"
                        on:click={onNext}><IconChevronRight class="rtl:-scale-x-100" /></button
                    >
                </div>
            {/if}
            <button
                type="button"
                class="ask-icon"
                aria-label={headLine ? $LL.chat.brick.closeCard() : $LL.chat.botAsk.closeCard()}
                disabled={sending}
                data-testid="botAskClose"
                on:click={() => tap({ action: "close" })}><IconX /></button
            >
        </div>

        {#if glance.pay || glance.lines.length > 0}
            <!-- With more than shows here, a button lies over the whole box: a tap anywhere on it opens all of it -->
            <div class="ask-lines ask-glance" class:more={seeAll} data-testid="botAskGlance">
                {#if glance.pay}
                    <span class="ask-row-end">
                        <span class="ask-whole" data-testid="botAskPay"
                            >{#if glance.pay.request}{$LL.chat.botAsk.moneyRequest()} ·
                            {/if}{#if glance.pay.who}<bdi>{glance.pay.who}</bdi> ·
                            {/if}<bdi class="ask-sum">{glance.pay.amount}</bdi></span
                        >
                        {#if seeAll && glance.lines.length === 0}<span class="ask-see" aria-hidden="true"
                                >{$LL.chat.botAsk.seeAll()}</span
                            >{/if}
                    </span>
                {/if}
                {#each glance.lines as line, i (i)}
                    <span class="ask-row-end" class:single={!line.whole}>
                        <span class={line.whole ? "ask-whole" : "ask-one"} data-cut={line.whole ? undefined : ""}
                            >{#if line.label}<bdi class="ask-label">{line.label}</bdi> {/if}<bdi>{line.text}</bdi></span
                        >
                        {#if seeAll && i === glance.lines.length - 1}<span class="ask-see" aria-hidden="true"
                                >{$LL.chat.botAsk.seeAll()}</span
                            >{/if}
                    </span>
                {/each}
                {#if seeAll}
                    <button
                        type="button"
                        class="ask-cover"
                        aria-label={$LL.chat.botAsk.seeAll()}
                        data-testid="botAskSeeAll"
                        on:click={openFull}
                    />
                {/if}
            </div>
        {/if}

        <!-- These sit above the choices and buttons, which so never move when one of them appears -->
        {#if shown.notReviewed}
            <span class="ask-who" data-testid="botAskNotReviewed"
                ><IconAlertTriangle /><BotAskWords
                    text={$LL.chat.botAsk.notReviewed({ name: isolate(botName) })}
                /></span
            >
        {/if}
        {#if queuedClosingSoon}
            <div class="ask-row">
                <span class="ask-who"
                    ><IconClock />{$LL.chat.botAsk.queuedClosesSoon({
                        at: queuedClosingSoon.at,
                        total: queuedClosingSoon.total,
                    })}</span
                >
                <button type="button" class="ask-small" data-testid="botAskShowQueued" on:click={onShowQueued}>
                    {$LL.chat.botAsk.showIt()}
                </button>
            </div>
        {/if}
        {#if soon}
            <div class="ask-row">
                <span class="ask-who"><IconClock />{$LL.chat.botAsk.closesSoon()}</span>
                <button
                    type="button"
                    class="ask-small"
                    disabled={sending}
                    data-testid="botAskMoreTime"
                    on:click={() => tap({ action: "moreTime" })}>{$LL.chat.botAsk.moreTime()}</button
                >
            </div>
        {/if}
        {#if failed}
            <span class="ask-warn" role="status" data-testid="botAskSendFailed"
                ><IconAlertTriangle />{$LL.chat.botAsk.sendFailed()}</span
            >
        {/if}

        {#if question}
            {#if shown.sayYes}
                <span class="ask-say" data-testid="botAskSayYes">{$LL.chat.botAsk.sayYesOrTap()}</span>
            {/if}
            <div class="ask-options" role="group" aria-label={shown.title}>
                {#each question.choices as choice (choice.id)}
                    {@const isTicked = ticked.includes(choice.id)}
                    <button
                        type="button"
                        class="ask-choice"
                        class:ticked={isTicked}
                        disabled={sending}
                        role={question.multiple ? "checkbox" : undefined}
                        aria-checked={question.multiple ? isTicked : undefined}
                        data-testid="botAskChoice"
                        data-choice={choice.id}
                        on:click={() => choose(choice.id)}
                    >
                        {#if question.multiple}
                            <span class="ask-tick" aria-hidden="true"
                                >{#if isTicked}<IconCheck />{/if}</span
                            >
                        {/if}
                        <span class="ask-choice-text">
                            <b class="ask-choice-name"><bdi>{choice.label}</bdi></b>
                            {#if choice.line}<span class="ask-choice-line"><bdi>{choice.line}</bdi></span>{/if}
                        </span>
                    </button>
                {/each}
                {#if question.multiple}
                    <button
                        type="button"
                        class="ask-option main"
                        disabled={sending || tickedInOrder.length === 0}
                        data-testid="botAskContinue"
                        on:click={() => tap({ action: "pick", choices: tickedInOrder })}
                    >
                        {$LL.chat.botAsk.continueWith({ count: tickedInOrder.length })}
                    </button>
                {/if}
            </div>
        {/if}

        {#if !question}
            <div class="ask-options" role="group" aria-label={shown.title}>
                {#each options.filter((option) => !pair.includes(option)) as option (option.id)}
                    <button
                        type="button"
                        class="ask-option"
                        disabled={sending}
                        data-testid="botAskOption"
                        data-option={option.id}
                        on:click={() => tap({ action: "decide", option: option.id })}
                    >
                        <bdi>{option.label}</bdi>
                    </button>
                {/each}
                <div class="ask-pair">
                    <!-- Takes what the buttons leave; a line that does not fit there goes under it, out of sight -->
                    <span class="ask-hint">
                        {#if shown.sayYes}
                            <span class="ask-say" data-testid="botAskSayYes">{$LL.chat.botAsk.sayYesOrTap()}</span>
                        {/if}
                    </span>
                    {#each pair as option (option.id)}
                        <button
                            type="button"
                            class="ask-option"
                            class:main={option.id === "approve"}
                            disabled={sending}
                            data-testid="botAskOption"
                            data-option={option.id}
                            on:click={() => tap({ action: "decide", option: option.id })}
                        >
                            <bdi>{option.label}</bdi>
                        </button>
                    {/each}
                </div>
            </div>
        {/if}
    </div>
{:else}
    <div
        class="ask mx-4 mb-3 flex flex-col"
        class:mt-2={!docked}
        class:answered={!open}
        class:docked
        data-testid="botAskCard"
        use:stays
    >
        <div class="ask-head">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                {#if docked}
                    <span class="ask-from"
                        ><BotAskWords
                            text={headLine ?? $LL.chat.botAsk.needsAnswer({ name: isolate(botName) })}
                        /></span
                    >
                {/if}
                <b class="ask-title"><bdi>{shown.title}</bdi></b>
                {#if shown.actsAs || shown.everyTime}
                    <span class="ask-acts {account ? KEEP_OUT_OF_RECORDINGS : ''}" data-testid="botAskActs">
                        {#if shown.actsAs}<BotAskWords
                                text={account
                                    ? $LL.chat.botAsk.accountFrom({
                                          account: isolate(account),
                                          app: isolate(shown.actsAs),
                                      })
                                    : $LL.chat.botAsk.usesAccount({ account: isolate(shown.actsAs) })}
                            />{/if}
                        {#if shown.actsAs && shown.everyTime}
                            ·
                        {/if}
                        {#if shown.everyTime}{$LL.chat.botAsk.asksEveryTime()}{/if}
                    </span>
                {/if}
            </div>
            {#if docked && open && position && position.total > 1}
                <div class="ask-pager">
                    <button
                        type="button"
                        class="ask-icon"
                        aria-label={$LL.chat.botAsk.previousCard()}
                        disabled={position.at === 1}
                        data-testid="botAskPrevious"
                        on:click={onPrevious}><IconChevronLeft class="rtl:-scale-x-100" /></button
                    >
                    <span>{$LL.chat.botAsk.pager({ at: position.at, total: position.total })}</span>
                    <button
                        type="button"
                        class="ask-icon"
                        aria-label={$LL.chat.botAsk.nextCard()}
                        disabled={position.at === position.total}
                        data-testid="botAskNext"
                        on:click={onNext}><IconChevronRight class="rtl:-scale-x-100" /></button
                    >
                </div>
            {/if}
            {#if docked && open}
                <button
                    type="button"
                    class="ask-icon"
                    aria-label={headLine ? $LL.chat.brick.closeCard() : $LL.chat.botAsk.closeCard()}
                    disabled={sending}
                    data-testid="botAskClose"
                    on:click={() => tap({ action: "close" })}><IconX /></button
                >
            {/if}
        </div>

        {#if shown.lines.length > 0 && open}
            {#if expandable}
                <!-- The whole details box is the tap area: tap anywhere on it to show or hide the rest -->
                <button
                    type="button"
                    class="ask-lines ask-lines-tap"
                    class:clamped={!showAll}
                    aria-expanded={showAll}
                    data-testid="botAskDetails"
                    on:click={() => (showAll = !showAll)}
                >
                    {#each shownLines as line, i (i)}
                        <span class="ask-line"
                            >{#if line.label}<bdi class="ask-label">{line.label}</bdi> {/if}<bdi>{line.text}</bdi></span
                        >
                    {/each}
                    <span class="ask-more">
                        {showAll
                            ? $LL.chat.botAsk.showLess()
                            : $LL.chat.botAsk.showAllDetails({ count: shown.lines.length })}
                        {#if showAll}<IconChevronUp />{:else}<IconChevronDown />{/if}
                    </span>
                </button>
            {:else}
                <div class="ask-lines" data-testid="botAskDetails">
                    {#each shownLines as line, i (i)}
                        <span class="ask-line"
                            >{#if line.label}<bdi class="ask-label">{line.label}</bdi> {/if}<bdi>{line.text}</bdi></span
                        >
                    {/each}
                </div>
            {/if}
        {/if}

        {#if open}
            {#if !question && shown.sayYes && options.length === 2}
                <!-- Asked out loud too (picture "ask out loud", 24 Dec 2026): the line, then "don't" and the action beside it -->
                <div class="ask-foot" role="group" aria-label={shown.title}>
                    <span class="ask-say" data-testid="botAskSayYes">{$LL.chat.botAsk.sayYesOrTap()}</span>
                    <div class="ask-foot-options">
                        {#each [...options].reverse() as option (option.id)}
                            <button
                                type="button"
                                class="ask-option"
                                class:main={option.id === "approve"}
                                disabled={sending}
                                data-testid="botAskOption"
                                data-option={option.id}
                                on:click={() => tap({ action: "decide", option: option.id })}
                            >
                                <bdi>{option.label}</bdi>
                            </button>
                        {/each}
                    </div>
                </div>
            {:else if !question}
                {#if shown.sayYes}
                    <span class="ask-say" data-testid="botAskSayYes">{$LL.chat.botAsk.sayYesOrTap()}</span>
                {/if}
                <div class="ask-options" role="group" aria-label={shown.title}>
                    {#each options as option (option.id)}
                        <button
                            type="button"
                            class="ask-option"
                            class:main={option.id === "approve"}
                            disabled={sending}
                            data-testid="botAskOption"
                            data-option={option.id}
                            on:click={() => tap({ action: "decide", option: option.id })}
                        >
                            <bdi>{option.label}</bdi>
                        </button>
                    {/each}
                </div>
            {/if}
            {#if !question && shown.app && onOpenApp}
                {@const cardApp = shown.app}
                <button type="button" class="ask-app" data-testid="botAskAppLink" on:click={() => onOpenApp?.(cardApp)}
                    ><BotAskWords
                        text={$LL.chat.brick.apps.control.cardLink({
                            brick: isolate(botName),
                            app: isolate(cardApp.name),
                        })}
                    /></button
                >
            {/if}
            {#if queuedClosingSoon}
                <div class="ask-row">
                    <span class="ask-who"
                        ><IconClock />{$LL.chat.botAsk.queuedClosesSoon({
                            at: queuedClosingSoon.at,
                            total: queuedClosingSoon.total,
                        })}</span
                    >
                    <button type="button" class="ask-small" data-testid="botAskShowQueued" on:click={onShowQueued}>
                        {$LL.chat.botAsk.showIt()}
                    </button>
                </div>
            {/if}
            {#if soon}
                <div class="ask-row">
                    <span class="ask-who"><IconClock />{$LL.chat.botAsk.closesSoon()}</span>
                    <button
                        type="button"
                        class="ask-small"
                        disabled={sending}
                        data-testid="botAskMoreTime"
                        on:click={() => tap({ action: "moreTime" })}>{$LL.chat.botAsk.moreTime()}</button
                    >
                </div>
            {/if}
        {:else if question && pickedNames.length > 0}
            <span class="ask-done" data-testid="botAskPicked"
                ><IconCheck /><BotAskWords text={$LL.chat.botAsk.picked({ label: isolate(pickedText) })} /></span
            >
        {:else if question && answer?.typed}
            <span class="ask-who" data-testid="botAskAnswered">{$LL.chat.botAsk.answeredByTyping()}</span>
        {:else if question && answer?.spoken}
            <span class="ask-who" data-testid="botAskAnswered">{$LL.chat.botAsk.answeredOutLoud()}</span>
        {:else if picked}
            <span class="ask-done"
                ><IconCheck /><BotAskWords text={$LL.chat.botAsk.picked({ label: isolate(picked.label) })} /></span
            >
            {#if answer?.allowedMore}
                <div class="ask-row">
                    <span class="ask-who"><bdi>{answer.allowedMore}</bdi></span>
                    <button
                        type="button"
                        class="ask-small"
                        disabled={sending}
                        data-testid="botAskAskAgain"
                        on:click={() => tap({ action: "askAgain" })}>{$LL.chat.botAsk.askAgain()}</button
                    >
                </div>
            {/if}
            {#if answer?.unknown}
                <span class="ask-warn"
                    ><IconAlertTriangle /><BotAskWords
                        text={$LL.chat.botAsk.unknownOutcome({
                            app: isolate(app),
                            name: isolate(botName),
                            title: isolate(shown.title),
                        })}
                    /></span
                >
                {#if shown.checkAt}
                    <a class="ask-small" href={shown.checkAt.url} target="_blank" rel="noreferrer noopener">
                        <BotAskWords text={$LL.chat.botAsk.openApp({ app: isolate(app) })} />
                    </a>
                {/if}
            {:else if answer?.result && !looksLikeData(answer.result)}
                <span class="ask-result"><bdi>{answer.result}</bdi></span>
            {/if}
        {:else if answer?.typed}
            <!-- In nearby chat what the person said may have been spoken, so the line doesn't say "typed" -->
            <span class="ask-who">{shown.private ? $LL.chat.botAsk.saidSomethingElse() : $LL.chat.botAsk.typed()}</span>
        {:else if answer?.closed}
            <div class="ask-row">
                <span class="ask-who"
                    ><IconX />{answer.signedInAgain ? $LL.chat.botAsk.signedInAgain() : $LL.chat.botAsk.closed()}</span
                >
                <button
                    type="button"
                    class="ask-small"
                    disabled={sending}
                    data-testid="botAskReviewAgain"
                    on:click={() => tap({ action: "reviewAgain" })}>{$LL.chat.botAsk.reviewAgain()}</button
                >
            </div>
        {:else}
            <div class="ask-row">
                <span class="ask-who"><IconClock />{$LL.chat.botAsk.expired({ minutes: shown.waitMinutes })}</span>
                <button
                    type="button"
                    class="ask-small"
                    disabled={sending}
                    data-testid="botAskReviewAgain"
                    on:click={() => tap({ action: "reviewAgain" })}>{$LL.chat.botAsk.reviewAgain()}</button
                >
            </div>
        {/if}
        <!-- In nearby chat only the person who asked has this card, and the line says so while it waits (#1658) -->
        {#if shown.private && open && !question}
            <span class="ask-private" data-testid="botAskPrivate"><IconLock />{$LL.chat.botAsk.onlyYouSeeCard()}</span>
        {/if}
        <!-- A tap on an ended card (Review again, Ask me again) can fail too, so this shows in every state -->
        {#if failed}
            <span class="ask-warn" role="status" data-testid="botAskSendFailed"
                ><IconAlertTriangle />{$LL.chat.botAsk.sendFailed()}</span
            >
        {/if}
        {#if shown.notReviewed && open}
            <span class="ask-who" data-testid="botAskNotReviewed"
                ><IconAlertTriangle /><BotAskWords
                    text={$LL.chat.botAsk.notReviewed({ name: isolate(botName) })}
                /></span
            >
        {/if}
        {#if question && open}
            <!-- Under every warning row, so a choice never moves when one of them appears -->
            {#if shown.sayYes}
                <span class="ask-say" data-testid="botAskSayYes">{$LL.chat.botAsk.sayYesOrTap()}</span>
            {/if}
            <div class="ask-options" role="group" aria-label={shown.title}>
                {#each question.choices as choice (choice.id)}
                    {@const isTicked = ticked.includes(choice.id)}
                    <button
                        type="button"
                        class="ask-choice"
                        class:ticked={isTicked}
                        disabled={sending}
                        role={question.multiple ? "checkbox" : undefined}
                        aria-checked={question.multiple ? isTicked : undefined}
                        data-testid="botAskChoice"
                        data-choice={choice.id}
                        on:click={() => choose(choice.id)}
                    >
                        {#if question.multiple}
                            <span class="ask-tick" aria-hidden="true"
                                >{#if isTicked}<IconCheck />{/if}</span
                            >
                        {/if}
                        <span class="ask-choice-text">
                            <b class="ask-choice-name"><bdi>{choice.label}</bdi></b>
                            {#if choice.line}<span class="ask-choice-line"><bdi>{choice.line}</bdi></span>{/if}
                        </span>
                    </button>
                {/each}
                {#if question.multiple}
                    <button
                        type="button"
                        class="ask-option main"
                        disabled={sending || tickedInOrder.length === 0}
                        data-testid="botAskContinue"
                        on:click={() => tap({ action: "pick", choices: tickedInOrder })}
                    >
                        {$LL.chat.botAsk.continueWith({ count: tickedInOrder.length })}
                    </button>
                {/if}
            </div>
            {#if shown.private}
                <span class="ask-private" data-testid="botAskPrivate"
                    ><IconLock />{$LL.chat.botAsk.onlyYouSeeCard()}</span
                >
            {/if}
        {/if}
    </div>
{/if}

<style>
    /* The same ink and soft violet ring as the reply limit card, and never wider than the message box below (mx-4). */
    .ask {
        gap: 10px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.22), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    /* A tall card scrolls inside itself; its parts never squeeze to fit */
    .ask > :global(*) {
        flex-shrink: 0;
    }
    .ask.docked {
        margin-bottom: 8px;
        max-height: 60vh;
        overflow-y: auto;
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.32), 0 -12px 32px -12px rgba(0, 0, 0, 0.6),
            0 0 24px -12px rgba(134, 41, 252, 0.55);
    }
    .ask-bar {
        gap: 10px;
        margin-bottom: 8px;
        padding-block: 8px;
        padding-inline: 14px 8px;
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.32), 0 0 24px -12px rgba(134, 41, 252, 0.55);
    }
    .ask-open {
        flex: none;
        min-width: 88px;
    }
    /* The small card on a phone's short chat: the same parts, closer together */
    .ask.ask-mini {
        gap: 8px;
        padding: 10px 12px;
    }
    .ask-mini .ask-pager {
        margin-inline-end: 0;
    }
    .ask-mini .ask-pager .ask-icon {
        width: 44px;
        margin-inline: 0;
    }
    .ask-glance {
        position: relative;
    }
    .ask-glance.more {
        min-height: 44px;
        justify-content: center;
    }
    .ask-cover {
        position: absolute;
        inset: 0;
        width: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: inherit;
        background: transparent;
        cursor: pointer;
    }
    .ask-cover:hover {
        background: rgba(255, 255, 255, 0.04);
    }
    .ask-cover:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    /* A row of the facts: its words, and "See all" after them where there is more */
    .ask-row-end {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 8px;
        min-width: 0;
    }
    /* Who and how much: as many rows as it takes, never cut */
    .ask-whole {
        min-width: 0;
        max-width: 100%;
    }
    .ask-sum {
        display: inline-block;
        max-width: 100%;
        font-weight: 700;
    }
    /* A line kept to one row is cut before "See all", which stays right after its words */
    .ask-row-end.single {
        flex-wrap: nowrap;
    }
    .ask-one {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .ask-see {
        flex: none;
        color: #c4b5fd;
        text-decoration: underline;
        text-underline-offset: 3px;
        white-space: nowrap;
    }
    /* "Say yes, or tap" and both buttons on one row; where the labels leave it no room, the line goes */
    .ask-pair {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 6px;
    }
    .ask-hint {
        display: flex;
        flex: 1 1 0;
        flex-wrap: wrap;
        min-width: 0;
        height: 44px;
        overflow: hidden;
    }
    /* Holds the first row, so a line wider than the room wraps below it */
    .ask-hint::before {
        content: "";
        width: 0;
        height: 44px;
    }
    .ask-hint .ask-say {
        font-size: 12px;
        line-height: 44px;
        white-space: nowrap;
    }
    .ask-pair .ask-option {
        flex: 0 1 auto;
        min-width: 64px;
        padding-inline: 12px;
    }
    .ask-head {
        display: flex;
        align-items: flex-start;
        gap: 4px;
    }
    .ask-from {
        font-size: 12px;
        font-weight: 600;
        color: #c4b5fd;
    }
    /* Plain icons, no tile behind them; the tap area is still 44px. */
    .ask-icon {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        margin-block: -10px;
        margin-inline: 0 -10px;
        padding: 0;
        border: 0;
        background: none;
        color: rgba(255, 255, 255, 0.7);
        cursor: pointer;
    }
    .ask-icon:disabled {
        opacity: 0.3;
        cursor: default;
    }
    .ask-icon :global(svg) {
        width: 20px;
        height: 20px;
    }
    .ask-pager {
        display: flex;
        align-items: center;
        flex: none;
        margin-inline-end: 6px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.6);
    }
    .ask-pager .ask-icon {
        width: 36px;
        margin-inline: 0;
    }
    .ask.answered {
        gap: 6px;
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .ask-title {
        font-size: 14px;
        line-height: 19px;
    }
    .ask-private {
        display: flex;
        align-items: center;
        gap: 8px;
        padding-top: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        color: rgba(255, 255, 255, 0.66);
        font-size: 14px;
    }
    .ask-key {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        min-width: 0;
        font-size: 13px;
        line-height: 18px;
    }
    .ask-amount {
        max-width: 100%;
    }
    .ask-acts {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.6);
    }
    .ask-lines {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        font-size: 13px;
        line-height: 18px;
    }
    .ask-label {
        color: rgba(255, 255, 255, 0.55);
    }
    /* The details box as one button: at least 44 px tall, the whole box reacts to a tap */
    .ask-lines-tap {
        width: 100%;
        min-height: 44px;
        margin: 0;
        border: 0;
        color: inherit;
        font: inherit;
        font-size: 13px;
        line-height: 18px;
        text-align: start;
        cursor: pointer;
    }
    .ask-lines-tap:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    .ask-line {
        display: block;
    }
    /* Folded: each line keeps to two lines, so a long description never pushes the buttons away */
    .ask-lines-tap.clamped .ask-line {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
    .ask-more {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-top: 4px;
        padding-top: 6px;
        border-top: 1px solid rgba(255, 255, 255, 0.06);
        font-size: 12.5px;
        color: #c4b5fd;
    }
    .ask-more :global(svg) {
        width: 18px;
        height: 18px;
        flex: none;
    }
    .ask-options {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    /* "Say yes, or tap" at the start, the two buttons at the end; they drop under the line when the card is narrow */
    .ask-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .ask-say {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.6);
    }
    .ask-foot-options {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-inline-start: auto;
    }
    .ask-option {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        padding: 6px 16px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
        text-align: center;
    }
    /* A choice on a question card: equal rows, none marked; one tap picks it. At least 44 px tall. */
    .ask-choice {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 52px;
        padding: 8px 14px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.06);
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .ask-choice:hover {
        background: rgba(255, 255, 255, 0.1);
    }
    .ask-choice.ticked {
        border-color: rgba(167, 139, 250, 0.6);
        background: rgba(134, 41, 252, 0.28);
    }
    .ask-choice:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .ask-choice-text {
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
    }
    .ask-choice-name {
        font-size: 14px;
        line-height: 19px;
    }
    .ask-choice-line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.62);
    }
    .ask-tick {
        display: grid;
        place-items: center;
        flex: none;
        width: 22px;
        height: 22px;
        border: 2px solid rgba(255, 255, 255, 0.5);
        border-radius: 6px;
        color: #14121e;
    }
    .ask-choice.ticked .ask-tick {
        border-color: #a78bfa;
        background: #a78bfa;
    }
    .ask-tick :global(svg) {
        width: 16px;
        height: 16px;
    }
    .ask-option.main {
        border: 0;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
    }
    .ask-option:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .ask-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    /* What the Brick may do with the card's App: a quiet link under the buttons, never one of them */
    .ask-app {
        align-self: center;
        min-height: 44px;
        margin: 0;
        padding: 0 8px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        color: #c9b8ff;
        text-decoration: underline;
        text-underline-offset: 3px;
        cursor: pointer;
    }
    .ask-app:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .ask-small {
        align-self: flex-start;
        display: inline-flex;
        align-items: center;
        min-height: 44px;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 13px;
        font-weight: 700;
        color: #fff;
        text-decoration: none;
        cursor: pointer;
        flex: none;
    }
    .ask-small:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .ask-warn {
        display: inline-flex;
        align-items: flex-start;
        gap: 6px;
        font-size: 13px;
        line-height: 18px;
        color: #fcd34d;
    }
    .ask-result {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.85);
    }
    .ask-option:focus-visible,
    .ask-choice:focus-visible,
    .ask-small:focus-visible,
    .ask-icon:focus-visible,
    .ask-lines-tap:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .ask-who,
    .ask-done {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.55);
    }
    .ask-done {
        font-size: 13px;
        color: rgba(255, 255, 255, 0.85);
    }
    .ask-who :global(svg),
    .ask-warn :global(svg),
    .ask-done :global(svg) {
        width: 1.2em;
        height: 1.2em;
        flex: none;
    }
</style>
