<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import type { ShortlistCard } from "@workadventure/shared-utils/src/ReplyCards";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import CardPicture from "./CardPicture.svelte";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "./replyCardsContext";
    import { compareWords, pickWords, shownSource, shownTitle, siteOfLink, type PickTemplates } from "./replyCardWords";
    import { changeTaps, currentTaps, messageCardTaps, tapsOf, type MessageCardTaps } from "./cardTaps";
    import { IconExternalLink } from "@wa-icons";

    export let card: ShortlistCard;
    /**
     * The Brick that answered, by its own name from its profile: the lines that say where a tap goes name it. Empty when the game does not
     * know it: the card is then only read (no taps), never given another name.
     */
    export let botName: string;
    /** The message was edited or deleted: its buttons no longer act. */
    export let stale = false;
    /** The message this card is in: sent along with a tap, so the Brick knows which card and which item the person picked. */
    export let messageId: string | undefined = undefined;
    /** Which piece of the reply this card is (counted from 0): two cards in one reply can have the same item numbers. */
    export let cardIndex = 0;
    /**
     * What this card's buttons did, kept by the message (not by this card): the reply shown as text and back draws the card again, and a tap
     * that is on its way or was sent is still that. A card drawn alone keeps its own.
     */
    export let taps: MessageCardTaps = messageCardTaps();

    const actions = hasContext(REPLY_CARDS_CONTEXT) ? getContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT) : undefined;
    // A card acts only for the account it was drawn for
    const drawnFor = actions?.accountId() ?? null;

    // What is being sent now ("pick-2", "compare"): while it is, no other tap sends anything. What was sent, and what could not be.
    $: mine = tapsOf($taps, cardIndex);
    $: pending = mine.pending;
    $: sent = mine.sent;
    $: failed = mine.failed;

    $: say = {
        pick: (values) => $LL.chat.replyCards.pickWords(values),
        pickFrom: (values) => $LL.chat.replyCards.pickFromWords(values),
        compare: (values) => $LL.chat.replyCards.compareWords(values),
    } as PickTemplates;
    $: canAct = !stale && actions !== undefined && botName.trim() !== "";

    async function send(key: string, words: string, pick: { item?: number; compare?: true }) {
        // A second tap while one is on its way, a card of an edited message, or a chat that is no longer this account's: nothing is sent
        const now = currentTaps(taps, cardIndex);
        if (now.pending !== undefined || !actions || stale || now.sent.has(key)) return;
        if (!actions.usable() || actions.accountId() !== drawnFor) {
            changeTaps(taps, cardIndex, (before) => ({ ...before, failed: key }));
            return;
        }
        changeTaps(taps, cardIndex, (before) => ({ ...before, pending: key, failed: undefined }));
        try {
            await actions.send(words, messageId ? { event: messageId, card: cardIndex, ...pick } : undefined);
            changeTaps(taps, cardIndex, (before) => ({ ...before, sent: new Set(before.sent).add(key) }));
        } catch (error) {
            console.warn("A card's choice could not be sent", error instanceof Error ? error.name : "error");
            changeTaps(taps, cardIndex, (before) => ({ ...before, failed: key }));
        } finally {
            // Only this tap ever set `pending` (a second tap returned at the top)
            changeTaps(taps, cardIndex, (before) => ({ ...before, pending: undefined }));
        }
    }

    /** The line under a button: what is being sent, what went, or what could not. Its inputs are passed in so the card redraws when they change. */
    function lineOf(
        key: string,
        sending: string | undefined,
        done: ReadonlySet<string>,
        notSent: string | undefined,
        words: { sending: () => string; sent: () => string; failed: () => string }
    ): string {
        if (sending === key) return words.sending();
        if (done.has(key)) return words.sent();
        return notSent === key ? words.failed() : "";
    }
</script>

<section
    class="card"
    data-testid="replyCardShortlist"
    aria-label={card.title ?? $LL.chat.replyCards.listTitle({ count: card.items.length })}
>
    <h4 class="head">
        <span class="title">{card.title ?? $LL.chat.replyCards.listTitle({ count: card.items.length })}</span>
    </h4>
    {#if canAct}<p class="shared-line" dir="auto">{$LL.chat.replyCards.sharedLine({ name: botName })}</p>{/if}
    <ul class="items">
        {#each card.items as item, index (index)}
            {@const site = siteOfLink(item.link)}
            {@const key = `pick-${index}`}
            <li class="item">
                <CardPicture reference={item.picture?.media} name={item.source ?? item.title} />
                <div class="text">
                    {#if item.link && site}
                        <!-- The title and the shop are ONE real link: it only opens the page, outside Universe. It never sends anything. -->
                        <a
                            class="name link"
                            dir="auto"
                            href={item.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={shownSource(item)
                                ? $LL.chat.replyCards.linkLabel({
                                      title: shownTitle(item),
                                      shop: shownSource(item) ?? "",
                                  })
                                : $LL.chat.replyCards.linkLabelNoShop({ title: shownTitle(item) })}
                        >
                            <b>{shownTitle(item)}</b>{#if shownSource(item)}<span class="shop">
                                    {shownSource(item)}</span
                                >{/if}<IconExternalLink font-size={12} aria-hidden="true" />
                        </a>
                        <span class="site" dir="ltr">{site}</span>
                    {:else}
                        <b class="name" dir="auto">{shownTitle(item)}</b>
                        {#if shownSource(item)}<span class="detail" dir="auto">{shownSource(item)}</span>{/if}
                    {/if}
                    {#if item.caption}
                        <span class="detail" dir="auto">{item.caption}</span>
                    {/if}
                    {#if item.price || item.rating !== undefined}
                        <span class="chips">
                            {#if item.price}<span class="chip" dir="auto">{item.price}</span>{/if}
                            {#if item.rating !== undefined}
                                <span class="chip" aria-label={`${item.rating.toLocaleString($locale)} / 5`}
                                    >★ {item.rating.toLocaleString($locale)}</span
                                >
                            {/if}
                        </span>
                    {/if}
                    {#if canAct}
                        <span class="actions">
                            <button
                                class="pill pick"
                                type="button"
                                disabled={pending !== undefined || sent.has(key)}
                                aria-label={$LL.chat.replyCards.pickLabel({ title: shownTitle(item), name: botName })}
                                on:click={() => send(key, pickWords(item, say), { item: index })}
                            >
                                {$LL.chat.replyCards.pick()}
                            </button>
                        </span>
                    {/if}
                    {#if lineOf(key, pending, sent, failed, $LL.chat.replyCards)}
                        <span class="state" role="status"
                            >{lineOf(key, pending, sent, failed, $LL.chat.replyCards)}</span
                        >
                    {/if}
                </div>
            </li>
        {/each}
    </ul>
    {#if card.compare && canAct && card.items.length >= 2}
        <button
            class="pill quiet wide"
            type="button"
            disabled={pending !== undefined || sent.has("compare")}
            aria-label={$LL.chat.replyCards.compareLabel({ name: botName, count: card.items.length })}
            on:click={() => send("compare", compareWords(card, say, $locale), { compare: true })}
        >
            {$LL.chat.replyCards.compare({ name: botName, count: card.items.length })}
        </button>
        {#if lineOf("compare", pending, sent, failed, $LL.chat.replyCards)}
            <span class="state" role="status">{lineOf("compare", pending, sent, failed, $LL.chat.replyCards)}</span>
        {/if}
    {/if}
    {#if stale}<span class="state">{$LL.chat.replyCards.gone()}</span>{/if}
</section>

<style>
    .card {
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 4px 8px 8px;
        padding: 8px 10px 10px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
    }
    .head {
        margin: 0 0 6px;
        font-size: 13px;
        line-height: 1.3;
        display: flex;
        flex-direction: column;
        gap: 1px;
    }
    .title {
        font-weight: 700;
        /* Nothing is clipped: a long or enlarged title takes the lines it needs */
        overflow-wrap: anywhere;
    }
    .shared-line {
        margin: 0 0 8px;
        font-size: 11.5px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.75);
        /* A long Brick name wraps, it is never cut */
        overflow-wrap: anywhere;
    }
    .items {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .item {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        min-width: 0;
    }
    .text {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        flex: 1;
    }
    .name {
        font-size: 13.5px;
        line-height: 1.3;
        /* No clamp and no cut: the title is shown whole and a tap sends it whole, so everything that is sent is seen */
        overflow-wrap: anywhere;
    }
    a.link {
        display: block;
        color: #fff;
        text-decoration: underline;
        text-underline-offset: 2px;
        /* A tap area of at least 24 x 24 CSS px (WCAG 2.2, 2.5.8) */
        min-height: 24px;
    }
    a.link:focus-visible {
        outline: 2px solid white;
        outline-offset: 2px;
        border-radius: 2px;
    }
    .shop {
        font-weight: 400;
        opacity: 0.8;
        margin-inline-start: 4px;
    }
    .detail {
        font-size: 11.5px;
        color: rgba(255, 255, 255, 0.65);
        overflow-wrap: anywhere;
    }
    .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
    }
    .chip {
        font-size: 11px;
        padding: 1px 7px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
        unicode-bidi: isolate;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 2px;
    }
    .pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-height: 28px;
        min-width: 24px;
        padding: 3px 11px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        border: 1px solid rgba(255, 255, 255, 0.25);
        background: transparent;
        color: white;
        cursor: pointer;
        text-decoration: none;
    }
    .pill:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.12);
    }
    .pill:focus-visible {
        outline: 2px solid white;
        outline-offset: 2px;
    }
    .pill:disabled {
        opacity: 0.55;
        cursor: default;
    }
    .pill.pick {
        background: rgba(255, 255, 255, 0.92);
        color: #1b1b2f;
        border-color: transparent;
    }
    .pill.wide {
        margin-top: 10px;
        width: 100%;
        justify-content: center;
    }
    .site {
        font-weight: 400;
        font-size: 11px;
        color: rgba(255, 255, 255, 0.75);
        /* Never cut: the real domain is always shown whole, beside the link */
        overflow-wrap: anywhere;
    }
    .state {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.75);
    }
    @media (prefers-reduced-motion: no-preference) {
        .pill {
            transition: background 120ms;
        }
    }
</style>
