<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import PageNote from "../../../external-modules/bots/components/page/PageNote.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { dayOf, parsePageSales, type PageSales, type Sale, type SaleState, type SalesList } from "./Apps";
    import AppSection from "./AppSection.svelte";
    import AppsShell from "./AppsShell.svelte";

    /**
     * "Your sales" of one page that takes payments: each order with where it stands (refunds as the payment service shows
     * them), test payments apart, what the buyer chose to say, and "Mark as sent". Nothing here moves money. There are no
     * buyer names: Universe holds none.
     */
    export let jobId: string;
    export let onBack: () => void;

    $: text = $LL.chat.brick.apps;
    $: words = $LL.chat.brick.apps.sales;

    let sales: PageSales | undefined;
    let failed = false;
    let busy = false;
    // Sales marked as sent on this visit: a mis-tap can be taken back here
    let justSent = new Set<string>();
    // Each reading is numbered: only the latest is shown
    let reading = 0;
    let gone = false;

    async function load(): Promise<void> {
        const mine = ++reading;
        try {
            const parsed = parsePageSales(await botApiService.getPageSales(jobId));
            if (mine !== reading) return;
            if (parsed) sales = parsed;
            failed = !parsed;
        } catch (error) {
            if (mine !== reading) return;
            console.warn("Could not read the sales", error);
            failed = true;
        }
    }

    /** The list first, then a look for refunds at the payment service: the screen never waits for that one */
    async function open(): Promise<void> {
        await load();
        if (gone || !sales?.refundsReported) return;
        try {
            const answer = (await botApiService.checkPageRefunds(jobId)) as { refunded?: unknown } | undefined;
            if (!gone && Array.isArray(answer?.refunded) && answer.refunded.length > 0) await load();
        } catch (error) {
            console.warn("Could not look for refunds", error);
        }
    }

    /** One change, then the list read again */
    async function change(work: () => Promise<unknown>): Promise<boolean> {
        if (busy) return false;
        busy = true;
        let done = true;
        try {
            await work();
        } catch (error) {
            console.warn("A change to the sales did not go through", error);
            warningMessageStore.addWarningMessage(words.markFailed());
            done = false;
        }
        await load();
        // eslint-disable-next-line require-atomic-updates
        busy = false;
        return done;
    }

    async function mark(sale: Sale, sent: boolean) {
        if (!(await change(() => botApiService.markSale(sale.id, sent)))) return;
        if (sent) justSent.add(sale.id);
        else justSent.delete(sale.id);
        justSent = justSent;
    }

    const stop = () => change(() => botApiService.stopAppPage(jobId));
    const soldOut = (itemId: string, value: boolean) =>
        change(() => botApiService.markItemSoldOut(jobId, itemId, value));

    /** "1 Cedar, 2 Sea salt" */
    const linesOf = (sale: Sale): string =>
        (sale.lines ?? []).map((line) => `${line.qty} \u2068${line.name}\u2069`).join(", ");

    /** Adds the orders before the oldest shown, to the real or the test list */
    async function earlier(kind: "live" | "test") {
        const before = sales?.[kind].next;
        if (!before || busy) return;
        busy = true;
        const mine = reading;
        try {
            const parsed = parsePageSales(await botApiService.getPageSales(jobId, { kind, time: before }));
            // The list was read afresh meanwhile: these no longer continue it
            if (mine !== reading || !sales) return;
            if (!parsed) throw new Error("The earlier sales could not be read");
            sales = {
                ...sales,
                [kind]: { orders: [...sales[kind].orders, ...parsed[kind].orders], next: parsed[kind].next },
            };
        } catch (error) {
            console.warn("Could not read the earlier sales", error);
            warningMessageStore.addWarningMessage(words.loadFailed());
        } finally {
            // eslint-disable-next-line require-atomic-updates
            busy = false;
        }
    }

    /** "Today, 10:12 AM", "Yesterday", "9 Nov" */
    function whenOf(at: string): string {
        const date = new Date(at);
        const now = new Date();
        if (date.toDateString() === now.toDateString()) {
            return words.today({ time: date.toLocaleTimeString($locale, { hour: "numeric", minute: "2-digit" }) });
        }
        const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        return date.toDateString() === yesterday.toDateString() ? words.yesterday() : dayOf(at, $locale);
    }

    function stateWord(state: SaleState): string {
        switch (state) {
            case "paid":
                return words.paid();
            case "sent":
                return words.sent();
            case "partly_refunded":
                return words.partlyRefunded();
            case "refunded":
                return words.refunded();
            case "checking":
                return words.checking();
            default:
                return words.cantConfirm();
        }
    }

    let groups: { kind: "live" | "test"; title: string; list: SalesList }[] = [];
    $: groups = sales
        ? [
              { kind: "live" as const, title: words.orders(), list: sales.live },
              { kind: "test" as const, title: words.testOrders(), list: sales.test },
          ].filter((group) => group.list.orders.length > 0)
        : [];

    onMount(() => {
        open().catch((error) => console.error(error));
    });
    onDestroy(() => (gone = true));
</script>

<AppsShell title={words.title()} backLabel={text.backToApps()} {onBack} testId="pageSales">
    {#if failed}
        <p class="pg-bad" data-testid="salesFailed">{words.loadFailed()}</p>
        <div class="pg-pad">
            <PageButton tall testId="salesTryAgain" on:click={() => void load()}>{text.tryAgain()}</PageButton>
        </div>
    {:else if !sales}
        <PageNote>{text.loading()}</PageNote>
    {:else}
        <div class="sl-card sl-page" data-testid="salesPage">
            <div class="sl-tx">
                <span class="sl-t">{sales.title}</span>
                <span class="sl-m"
                    >{sales.active
                        ? sales.takesPayments
                            ? words.takingPayments()
                            : words.notTaking()
                        : words.stopped()}</span
                >
            </div>
            {#if sales.active}
                <PageButton tall disabled={busy} testId="salesStop" on:click={() => void stop()}
                    >{text.pages.stop()}</PageButton
                >
            {/if}
        </div>

        {#if groups.length === 0}
            <PageNote>{words.none()}</PageNote>
        {/if}
        {#each groups as group (group.kind)}
            <AppSection title={group.title} testId="salesGroup-{group.kind}" />
            {#if group.kind === "test"}
                <p class="sl-foot">{words.testNote()}</p>
            {/if}
            {#each group.list.orders as sale (sale.id)}
                <div class="sl-card" data-testid="sale" data-kind={group.kind}>
                    <div class="sl-top">
                        <div class="sl-tx">
                            {#if sale.lines}
                                <span class="sl-t" data-testid="saleLines">{linesOf(sale)}</span>
                                <span class="sl-m">{whenOf(sale.at)} · <bdi>{sale.amount} {sale.currency}</bdi></span>
                            {:else}
                                <span class="sl-t"><bdi>{sale.amount} {sale.currency}</bdi></span>
                                <span class="sl-m">{whenOf(sale.at)}</span>
                            {/if}
                        </div>
                        <span class="sl-pill {sale.state}" data-testid="saleState">{stateWord(sale.state)}</span>
                    </div>
                    {#if sale.note}<p class="sl-note" dir="auto" data-testid="saleNote">"{sale.note}"</p>{/if}
                    {#if sale.contact}
                        <p class="sl-note" data-testid="saleContact">
                            {words.contact({ contact: `\u2068${sale.contact}\u2069` })}
                        </p>
                    {/if}
                    {#if sale.state === "paid" || (sale.state === "partly_refunded" && !sale.sent)}
                        <div class="sl-acts">
                            <PageButton
                                tall
                                disabled={busy}
                                testId="saleMarkSent"
                                on:click={() => void mark(sale, true)}>{words.markSent()}</PageButton
                            >
                        </div>
                    {:else if sale.sent && sale.state !== "refunded" && justSent.has(sale.id)}
                        <div class="sl-acts">
                            <PageButton
                                tall
                                disabled={busy}
                                testId="saleUndoSent"
                                on:click={() => void mark(sale, false)}>{words.undoSent()}</PageButton
                            >
                        </div>
                    {/if}
                </div>
            {/each}
            {#if group.list.next}
                <div class="pg-pad">
                    <PageButton tall disabled={busy} testId="salesEarlier" on:click={() => void earlier(group.kind)}
                        >{words.earlier()}</PageButton
                    >
                </div>
            {/if}
        {/each}

        {#if sales.items.length > 0}
            <AppSection title={words.items()} testId="salesItems" />
            {#each sales.items as item (item.id)}
                <div class="sl-card sl-page" data-testid="salesItem">
                    <div class="sl-tx">
                        <span class="sl-t" dir="auto">{item.name}</span>
                        <span class="sl-m"
                            ><bdi>{item.amount} {sales.currency}</bdi>{item.soldOut
                                ? ` · ${words.soldOut()}`
                                : ""}</span
                        >
                    </div>
                    <PageButton
                        tall
                        disabled={busy}
                        testId="salesItemSoldOut"
                        on:click={() => void soldOut(item.id, !item.soldOut)}
                        >{item.soldOut ? words.backOnSale() : words.markSoldOut()}</PageButton
                    >
                </div>
            {/each}
        {/if}

        <p class="sl-foot" data-testid="salesFoot">
            {words.footer()}
            {#if !sales.refundsReported}<span data-testid="salesNoRefunds">{words.noRefunds()}</span>{/if}
        </p>
    {/if}
</AppsShell>

<style>
    .pg-bad {
        margin: 0;
        padding: 0 4px;
        font-size: 13px;
        color: #ff8a7a;
    }
    .pg-pad {
        padding: 0 4px;
    }
    .sl-card {
        display: flex;
        flex-direction: column;
        flex: none;
        gap: 10px;
        padding: 14px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
    }
    .sl-page {
        flex-direction: row;
        align-items: center;
    }
    .sl-top {
        display: flex;
        align-items: flex-start;
        gap: 12px;
    }
    .sl-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .sl-t {
        font-size: 15px;
        font-weight: 600;
        overflow-wrap: anywhere;
    }
    .sl-m {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .sl-pill {
        flex: none;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font-size: 12px;
        font-weight: 600;
    }
    .sl-pill.paid {
        background: rgba(74, 222, 128, 0.16);
        color: #d5f5df;
    }
    .sl-pill.checking,
    .sl-pill.cant_confirm {
        background: rgba(245, 196, 81, 0.18);
        color: #fbe7b5;
    }
    .sl-pill.refunded,
    .sl-pill.partly_refunded {
        background: rgba(255, 112, 92, 0.18);
        color: #ffcfc7;
    }
    .sl-note {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.72);
        overflow-wrap: anywhere;
    }
    .sl-acts {
        display: flex;
    }
    .sl-foot {
        margin: 0;
        padding: 4px 8px;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.56);
    }
</style>
