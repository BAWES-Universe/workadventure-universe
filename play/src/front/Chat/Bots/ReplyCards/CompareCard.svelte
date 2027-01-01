<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import type { CompareCard } from "@workadventure/shared-utils/src/ReplyCards";
    import LL from "../../../../i18n/i18n-svelte";
    import CardFrame from "./CardFrame.svelte";
    import CardPicture from "./CardPicture.svelte";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "./replyCardsContext";
    import { pickWords, siteOfLink, type PickTemplates } from "./replyCardWords";
    import { messageCardTaps, sendCardTap, tapLine, tapsOf, type MessageCardTaps } from "./cardTaps";
    import { IconExternalLink } from "@wa-icons";

    /** Things side by side: a table where the card is wide enough, else each fact in turn with every thing's value beside its name. */
    export let card: CompareCard;
    export let botName: string;
    export let stale = false;
    export let messageId: string | undefined = undefined;
    export let cardIndex = 0;
    export let taps: MessageCardTaps = messageCardTaps();

    const actions = hasContext(REPLY_CARDS_CONTEXT) ? getContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT) : undefined;
    const drawnFor = actions?.accountId() ?? null;

    /** More things than this are never a table: its columns would be too narrow to read. */
    const TABLE_COLUMNS = 3;

    $: mine = tapsOf($taps, cardIndex);
    $: say = {
        pick: (values) => $LL.chat.replyCards.pickWords(values),
        pickFrom: (values) => $LL.chat.replyCards.pickFromWords(values),
        compare: (values) => $LL.chat.replyCards.compareWords(values),
    } as PickTemplates;
    $: canAct = !stale && actions !== undefined && botName.trim() !== "";
    $: best = card.best ? card.columns[card.best.column] : undefined;
    $: bestKey = card.best ? `pick-${card.best.column}` : "";
    $: pictured = card.columns.some((column) => column.picture);

    function pick() {
        if (!card.best || !best) return;
        sendCardTap({ taps, cardIndex, actions, drawnFor, stale, messageId }, bestKey, pickWords(best, say), {
            item: card.best.column,
        }).catch((error) => console.warn("A card's choice could not be sent", error));
    }
</script>

<CardFrame
    title={card.title ?? $LL.chat.replyCards.compareTitle({ count: card.columns.length })}
    testid="replyCardCompare"
    width={330}
>
    {#if card.best && best}
        <p class="why" dir="auto">
            {$LL.chat.replyCards.bestPick({ title: best.title })} · {card.best.reason}
        </p>
    {/if}

    {#if card.columns.length <= TABLE_COLUMNS}
        <table class="wide">
            {#if pictured}
                <tr>
                    <td />
                    {#each card.columns as column, index (index)}
                        <td><CardPicture reference={column.picture?.media} name={column.source ?? column.title} /></td>
                    {/each}
                </tr>
            {/if}
            <tr>
                <th scope="row">{$LL.chat.replyCards.compareName()}</th>
                {#each card.columns as column, index (index)}
                    {@const site = siteOfLink(column.link)}
                    <th scope="col" class="name">
                        {#if column.link && site}
                            <a
                                class="link"
                                href={column.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={column.source
                                    ? $LL.chat.replyCards.linkLabel({ title: column.title, shop: column.source })
                                    : $LL.chat.replyCards.linkLabelNoShop({ title: column.title })}
                                ><bdi>{column.title}</bdi></a
                            >
                            <!-- Where the name leads, as the narrow layout shows it: both are words the reply chose -->
                            <span class="site"><bdi dir="ltr">{site}</bdi></span>
                        {:else}
                            <bdi>{column.title}</bdi>
                        {/if}
                    </th>
                {/each}
            </tr>
            {#each card.rows as row, rowIndex (rowIndex)}
                <tr>
                    <th scope="row"><bdi>{row.label}</bdi></th>
                    {#each row.values as value, index (index)}
                        <td><bdi>{value}</bdi></td>
                    {/each}
                </tr>
            {/each}
        </table>
    {/if}

    <div class="stacked" class:always={card.columns.length > TABLE_COLUMNS}>
        <ul class="things">
            {#each card.columns as column, index (index)}
                {@const site = siteOfLink(column.link)}
                <li>
                    {#if pictured}
                        <CardPicture reference={column.picture?.media} name={column.source ?? column.title} />
                    {/if}
                    <span class="thing">
                        {#if column.link && site}
                            <a class="link" dir="auto" href={column.link} target="_blank" rel="noopener noreferrer"
                                >{column.title}</a
                            >
                            <span class="site" dir="ltr">{site}</span>
                        {:else}
                            <b dir="auto">{column.title}</b>
                        {/if}
                        {#if column.source}<span class="site" dir="auto">{column.source}</span>{/if}
                    </span>
                </li>
            {/each}
        </ul>
        {#each card.rows as row, rowIndex (rowIndex)}
            <div class="fact">
                <b dir="auto">{row.label}</b>
                <dl>
                    {#each row.values as value, index (index)}
                        <dt><bdi>{card.columns[index].title}</bdi></dt>
                        <dd><bdi>{value}</bdi></dd>
                    {/each}
                </dl>
            </div>
        {/each}
    </div>

    {#if card.best && best}
        {#if canAct}
            <p class="why" dir="auto">{$LL.chat.replyCards.sharedLine({ name: botName })}</p>
            <button
                class="pill pick"
                type="button"
                disabled={mine.pending !== undefined || mine.sent.has(bestKey)}
                aria-label={$LL.chat.replyCards.pickLabel({ title: best.title, name: botName })}
                on:click={pick}
            >
                {$LL.chat.replyCards.pickNamed({ title: best.title })}
            </button>
        {/if}
        {#if tapLine(bestKey, mine.pending, mine.sent, mine.failed, $LL.chat.replyCards)}
            <span class="state" role="status"
                >{tapLine(bestKey, mine.pending, mine.sent, mine.failed, $LL.chat.replyCards)}</span
            >
        {/if}
        {#if best.link && siteOfLink(best.link)}
            <p class="best-link">
                <a class="link" dir="auto" href={best.link} target="_blank" rel="noopener noreferrer">
                    {best.source ? $LL.chat.replyCards.linkAt({ title: best.title, shop: best.source }) : best.title}
                    <IconExternalLink font-size={12} aria-hidden="true" />
                </a>
                <span class="site" dir="ltr">{siteOfLink(best.link)}</span>
            </p>
        {/if}
    {/if}
    {#if stale}<span class="state">{$LL.chat.replyCards.gone()}</span>{/if}
</CardFrame>

<style>
    table {
        width: 100%;
        table-layout: fixed;
        border-collapse: collapse;
        /* The app frames every table it draws; a card's table is only its rows */
        border: 0;
        border-radius: 0;
        margin: 0 0 8px;
        font-size: 12px;
    }
    th,
    td {
        padding: 5px 4px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        text-align: start;
        vertical-align: top;
        overflow-wrap: anywhere;
    }
    th[scope="row"] {
        width: 56px;
        font-weight: 500;
        color: rgba(255, 255, 255, 0.65);
    }
    th.name {
        font-weight: 700;
    }
    th.name .site {
        display: block;
        font-weight: 400;
    }
    /* A narrow card (a phone) has no room for columns: each fact is read in turn */
    .stacked {
        display: none;
        margin: 0 0 8px;
        font-size: 12px;
    }
    .stacked.always {
        display: block;
    }
    @container (max-width: 279px) {
        .wide {
            display: none;
        }
        .stacked {
            display: block;
        }
    }
    .things {
        list-style: none;
        margin: 0 0 6px;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .things li {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        min-width: 0;
    }
    .thing {
        display: flex;
        flex-direction: column;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .fact {
        padding: 6px 0;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
    }
    dl {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 2px 8px;
        margin: 4px 0 0;
    }
    dt {
        color: rgba(255, 255, 255, 0.65);
        overflow-wrap: anywhere;
    }
    dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .best-link {
        margin: 8px 0 0;
        text-align: center;
        font-size: 12px;
    }
    /* A shop's address moves to the next line whole, and only breaks when it is wider than the card */
    .best-link .site {
        display: inline-block;
        max-width: 100%;
    }
</style>
