<script lang="ts">
    import LL from "../../i18n/i18n-svelte";
    import { basketTotal, type BasketLine } from "./PagePayments";
    import { IconChevronLeft, IconShield } from "@wa-icons";

    /**
     * "Your order": one check before paying, drawn by Universe over a page with items, never by the page. The buyer sees what
     * was picked and the total Universe added up, may write to the seller, and goes on to the payment service's own page.
     * Orbit's public page draws the same.
     */
    export let basket: BasketLine;
    export let onBack: (note: string, contact: string) => void;
    export let onPay: (note: string, contact: string) => void;
    /** A guest has no chat the seller could write to, so is only told their name is seen */
    export let guest = false;

    let note = basket.note ?? "";
    let contact = basket.contact ?? "";
    $: words = $LL.chat.artifacts;
    $: seller = basket.menu.seller;
    $: lines = basket.picked.flatMap((one) => {
        const item = basket.menu.items.find((candidate) => candidate.id === one.id);
        return item ? [{ ...item, qty: one.qty }] : [];
    });
    $: soldOut = lines.some((line) => line.soldOut);

    function money(minor: number): string {
        const { exponent, currency } = basket.menu;
        return `${(minor / 10 ** exponent).toFixed(exponent)} ${currency}`;
    }
</script>

<div class="oc" role="dialog" aria-label={words.orderTitle()} data-testid="orderCheck">
    <div class="oc-in">
        <header class="oc-head">
            <button
                type="button"
                class="oc-back"
                aria-label={words.orderBack()}
                data-testid="orderBack"
                on:click={() => onBack(note, contact)}><IconChevronLeft font-size="18" /></button
            >
            <h2>{words.orderTitle()}</h2>
        </header>
        <div class="oc-card">
            {#each lines as line (line.id)}
                <p class="oc-line" data-testid="orderLine">
                    <span class:gone={line.soldOut}
                        ><bdi>{line.name}</bdi> <span class="oc-dim">× {line.qty}</span></span
                    >
                    <bdi class="oc-b">{money(line.amountMinor * line.qty)}</bdi>
                </p>
            {/each}
            <p class="oc-line oc-total">
                <span class="oc-b">{words.orderTotal()}</span>
                <span class="oc-sum">
                    <bdi class="oc-b" data-testid="orderTotal">{money(basketTotal(basket))}</bdi>
                    <span class="oc-dim">{words.orderAddedUp()}</span>
                </span>
            </p>
        </div>
        <div class="oc-card">
            <p class="oc-for">{seller ? words.orderFor({ seller }) : words.orderForSeller()}</p>
            <label class="oc-field">
                {words.reachNote()}
                <input maxlength="500" data-testid="orderNote" bind:value={note} />
            </label>
            <label class="oc-field">
                {words.reachContact()}
                <input
                    maxlength="200"
                    placeholder={words.reachHint()}
                    data-testid="orderContact"
                    bind:value={contact}
                />
            </label>
        </div>
        <p class="oc-safe">
            <span class="oc-shield"><IconShield font-size="18" /></span>
            <span>{seller ? words.orderSafe({ seller }) : words.orderSafeSeller()}</span>
        </p>
        {#if basket.problem}
            <p class="oc-bad" role="alert">
                {basket.problem === "sold_out" ? words.orderSoldOut() : words.orderPriceChanged()}
            </p>
        {/if}
        <div class="oc-foot">
            {#if seller}<p class="oc-dim oc-by">{words.orderSoldBy({ seller })}</p>{/if}
            <p class="oc-dim oc-by" data-testid="orderNameSeen">
                {guest ? words.payNameSeenGuest() : words.payNameSeen()}
            </p>
            <button
                type="button"
                class="oc-pay"
                disabled={soldOut}
                data-testid="orderPay"
                on:click={() => onPay(note, contact)}>{words.orderPay()}</button
            >
        </div>
    </div>
</div>

<style>
    .oc {
        position: absolute;
        inset: 0;
        z-index: 3;
        overflow-y: auto;
        background: #14121e;
        font-size: 14px;
        color: #f3f1fa;
        text-align: start;
    }
    .oc-in {
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-sizing: border-box;
        max-width: 460px;
        min-height: 100%;
        margin: 0 auto;
        padding: 16px;
    }
    .oc p,
    .oc h2 {
        margin: 0;
    }
    .oc-head {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .oc-head h2 {
        font-size: 17px;
        font-weight: 700;
    }
    .oc-back {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        cursor: pointer;
    }
    :global([dir="rtl"]) .oc-back {
        transform: scaleX(-1);
    }
    .oc-card {
        display: grid;
        gap: 8px;
        padding: 12px 16px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
    }
    .oc-line {
        display: flex;
        justify-content: space-between;
        gap: 12px;
    }
    .oc-total {
        align-items: flex-end;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
    }
    .oc-sum {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
    }
    .oc-b {
        font-weight: 700;
    }
    .oc-dim {
        font-size: 12.5px;
        color: #b3acc7;
    }
    .gone {
        color: #b3acc7;
        text-decoration: line-through;
    }
    .oc-for {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: #b3acc7;
    }
    .oc-field {
        display: grid;
        gap: 4px;
        margin: 0;
        font-size: 13px;
        font-weight: 400;
        color: #b3acc7;
    }
    .oc-field input {
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 14px;
        color: #f3f1fa;
    }
    .oc-safe {
        display: flex;
        gap: 8px;
        font-size: 13px;
        line-height: 1.4;
        color: #b3acc7;
    }
    .oc-shield {
        flex: none;
    }
    .oc-bad {
        color: #fca5a5;
    }
    .oc-foot {
        display: grid;
        gap: 8px;
        margin-top: auto;
        padding-top: 16px;
    }
    .oc-by {
        text-align: center;
    }
    .oc-pay {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 48px;
        margin: 0;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        font: inherit;
        font-size: 15px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .oc-pay:disabled {
        opacity: 0.5;
        cursor: default;
    }
</style>
