<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import type { ShortlistCard } from "@workadventure/shared-utils/src/ReplyCards";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import CardPicture from "./CardPicture.svelte";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "./replyCardsContext";
    import {
        compareWords,
        pickWords,
        shownSite,
        shownSource,
        shownTitle,
        siteOfLink,
        type PickTemplates,
    } from "./replyCardWords";
    import { IconExternalLink } from "@wa-icons";

    export let card: ShortlistCard;
    /** The Brick that answered: named in the lines that say where a tap goes. */
    export let botName: string;
    /** The message was edited or deleted: its buttons no longer act. */
    export let stale = false;
    /** The message this card is in: sent along with a tap, so the Brick knows which card and which item the person picked. */
    export let messageId: string | undefined = undefined;
    /** Which piece of the reply this card is (counted from 0): two cards in one reply can have the same item numbers. */
    export let cardIndex = 0;

    const actions = hasContext(REPLY_CARDS_CONTEXT) ? getContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT) : undefined;
    // A card acts only for the account it was drawn for
    const drawnFor = actions?.accountId() ?? null;

    /** What is being sent now ("pick-2", "compare"): while it is, no other tap sends anything. */
    let pending: string | undefined;
    /** What was sent, and what could not be. */
    let sent = new Set<string>();
    let failed: string | undefined;

    $: say = {
        pick: (values) => $LL.chat.replyCards.pickWords(values),
        pickFrom: (values) => $LL.chat.replyCards.pickFromWords(values),
        compare: (values) => $LL.chat.replyCards.compareWords(values),
    } as PickTemplates;
    $: canAct = !stale && actions !== undefined;

    async function send(key: string, words: string, pick: { item?: number; compare?: true }) {
        // A second tap while one is on its way, a card of an edited message, or a chat that is no longer this account's: nothing is sent
        if (pending !== undefined || !actions || stale || sent.has(key)) return;
        if (!actions.usable() || actions.accountId() !== drawnFor) {
            failed = key;
            return;
        }
        pending = key;
        failed = undefined;
        try {
            await actions.send(words, messageId ? { event: messageId, card: cardIndex, ...pick } : undefined);
            sent = new Set(sent).add(key);
        } catch (error) {
            console.warn("A card's choice could not be sent", error instanceof Error ? error.name : "error");
            failed = key;
        } finally {
            // Only this tap ever set `pending` (a second tap returned at the top), so nothing else can have changed it meanwhile
            // eslint-disable-next-line require-atomic-updates
            pending = undefined;
        }
    }

    /** The line under a button: what is being sent, what went, or what could not. Its inputs are passed in so the card redraws when they change. */
    function lineOf(
        key: string,
        sending: string | undefined,
        done: Set<string>,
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
        {#if canAct}<span class="hint">{$LL.chat.replyCards.hint({ name: botName })}</span>{/if}
    </h4>
    <ul class="items">
        {#each card.items as item, index (index)}
            {@const site = siteOfLink(item.link)}
            {@const key = `pick-${index}`}
            <li class="item">
                <CardPicture reference={item.picture?.media} name={item.source ?? item.title} />
                <div class="text">
                    <b class="name" dir="auto">{shownTitle(item)}</b>
                    {#if item.source || item.caption}
                        <span class="detail" dir="auto"
                            >{[shownSource(item), item.caption].filter(Boolean).join(" · ")}</span
                        >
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
                    <span class="actions">
                        {#if item.link && site}
                            <a
                                class="pill quiet"
                                href={item.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={$LL.chat.replyCards.openLabel({
                                    title: shownTitle(item),
                                    site: shownSite(site),
                                })}
                            >
                                {$LL.chat.replyCards.open()}
                                <IconExternalLink font-size={12} aria-hidden="true" />
                                <span class="site" dir="ltr">{shownSite(site)}</span>
                            </a>
                        {/if}
                        {#if canAct}
                            <button
                                class="pill pick"
                                type="button"
                                disabled={pending !== undefined || sent.has(key)}
                                aria-label={$LL.chat.replyCards.pickLabel({ title: shownTitle(item) })}
                                on:click={() => send(key, pickWords(item, say), { item: index })}
                            >
                                {$LL.chat.replyCards.pick()}
                            </button>
                        {/if}
                    </span>
                    {#if lineOf(key, pending, sent, failed, $LL.chat.replyCards)}
                        <span class="state" role="status"
                            >{lineOf(key, pending, sent, failed, $LL.chat.replyCards)}</span
                        >
                    {/if}
                </div>
            </li>
        {/each}
    </ul>
    {#if card.compare && canAct}
        <button
            class="pill quiet wide"
            type="button"
            disabled={pending !== undefined || sent.has("compare")}
            on:click={() => send("compare", compareWords(card, say, $locale), { compare: true })}
        >
            {$LL.chat.replyCards.compare({ name: botName })}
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
        display: -webkit-box;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
    .hint {
        font-size: 11px;
        font-weight: 400;
        color: rgba(255, 255, 255, 0.6);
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
        /* No clamp: the title is cut to what a tap sends (56 characters), so everything that is sent is seen */
        overflow-wrap: anywhere;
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
        font-size: 10.5px;
        opacity: 0.7;
        /* Never cut by the box: a long site is cut from its START in the words, so the real domain always shows */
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
