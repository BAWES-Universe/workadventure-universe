<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import WokaImage from "../../../Components/Woka/WokaImage.svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService, type SalesQuery } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { inputFormFocusStore } from "../../../Stores/UserInputStore";
    import { dayOf, parseAllSales, parsePageSales, type PageSales, type Sale, type SalesList } from "./Apps";
    import AppSheet from "./AppSheet.svelte";
    import { csvOf, dayStart, itemsLine, saveFile, weekStart } from "./SalesWords";
    import { IconBuildingStore, IconChevronLeft, IconDownload, IconSearch, IconUser, IconX } from "@wa-icons";

    /**
     * "Sales" of one page that takes payments, or, with no `jobId`, of everything the person sold from all their pages
     * (the "Sales" row of the Bricks page): today, this week and what is waiting to be sent, a search and four filters,
     * each order with its next step, and the list as a file. A panel over the map on a computer, a sheet on a phone. Nothing
     * here moves money: a refund is made in the payment service. Only a buyer who was told the seller sees their name is
     * named.
     */
    export let jobId: string | undefined = undefined;
    export let onBack: () => void;
    /** Only an individual page has Stop. Its parent verifies the outcome against the current App and any move. */
    export let onStop: ((id: string) => Promise<void>) | undefined = undefined;

    type Filter = "all" | "tosend" | "sent" | "refunded";
    const FILTERS: Filter[] = ["all", "tosend", "sent", "refunded"];
    /** A short wait after the last letter, so a word is searched once */
    const SEARCH_WAIT_MS = 300;

    $: text = $LL.chat.brick.apps;
    $: words = $LL.chat.brick.apps.sales;

    let sales: PageSales | undefined;
    let failed = false;
    let busy = false;
    let exporting = false;
    let filter: Filter = "all";
    let query = "";
    let searching = false;
    let chosen: string | undefined;
    let sheet: { kind: "refund" | "contact"; sale: Sale } | undefined;
    let copied = false;
    // Sales marked as sent on this visit: a mis-tap can be taken back here
    let justSent = new Set<string>();
    // The sale just marked, as it is now, kept open when it has left the chosen filter's list
    let marked: { sale: Sale; test: boolean } | undefined;
    // Each reading is numbered: only the latest is shown
    let reading = 0;
    let gone = false;
    let waiting: ReturnType<typeof setTimeout> | undefined;

    // A narrow window gets the sheet, with one thing on it at a time
    const narrowQuery = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 900px)") : undefined;
    let narrow = narrowQuery?.matches ?? false;
    const resized = () => (narrow = narrowQuery?.matches ?? false);

    const ask = () => {
        const now = new Date();
        return {
            ...(filter === "all" ? {} : { filter }),
            ...(query.trim() ? { q: query.trim() } : {}),
            today: dayStart(now).toISOString(),
            week: weekStart(now, $locale).toISOString(),
        };
    };

    /** This page's sales, or everything sold when no page is named */
    const read = async (query: SalesQuery): Promise<PageSales | undefined> =>
        jobId
            ? parsePageSales(await botApiService.getPageSales(jobId, query))
            : parseAllSales(await botApiService.getAllSales(query));

    async function load(): Promise<void> {
        const mine = ++reading;
        try {
            const parsed = await read(ask());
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
            const answer = (await (jobId ? botApiService.checkPageRefunds(jobId) : botApiService.checkAllRefunds())) as
                | { refunded?: unknown; unread?: unknown }
                | undefined;
            const changed = [answer?.refunded, answer?.unread].some((ids) => Array.isArray(ids) && ids.length > 0);
            if (!gone && changed) await load();
        } catch (error) {
            console.warn("Could not look for refunds", error);
        }
    }

    function choose(next: Filter) {
        filter = next;
        chosen = undefined;
        marked = undefined;
        void load();
    }

    function search(value: string) {
        query = value;
        // What is open beside the list is one of the list's: a new search opens its own
        chosen = undefined;
        marked = undefined;
        if (waiting) clearTimeout(waiting);
        waiting = setTimeout(() => void load(), SEARCH_WAIT_MS);
    }

    function toggleSearch() {
        searching = !searching;
        if (!searching && query) search("");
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
        // The sale stays on screen when it leaves the chosen filter's list
        chosen = sale.id;
        const test =
            !!sales?.test.orders.some((one) => one.id === sale.id) || (marked?.sale.id === sale.id && marked.test);
        if (!(await change(() => botApiService.markSale(sale.id, sent)))) return;
        // A part refund is still said as one; anything else is now sent, or paid again
        const state = sale.state === "partly_refunded" ? sale.state : sent ? "sent" : "paid";
        // One change at a time (`busy`); a filter picked meanwhile has cleared `chosen`, so this is then not shown
        // eslint-disable-next-line require-atomic-updates
        marked = { sale: { ...sale, sent, state }, test };
        if (sent) justSent.add(sale.id);
        else justSent.delete(sale.id);
        justSent = justSent;
    }

    const stop = () => change(async () => jobId && (await onStop?.(jobId)));
    const soldOut = (itemId: string, value: boolean) =>
        change(async () => jobId && (await botApiService.markItemSoldOut(jobId, itemId, value)));

    /** Adds the orders before the oldest shown, to the real or the test list */
    async function earlier(kind: "live" | "test") {
        const before = sales?.[kind].next;
        if (!before || busy) return;
        busy = true;
        const mine = reading;
        try {
            const parsed = await read({ ...ask(), kind, before });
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

    const money = (sale: Sale): string => `${sale.amount} ${sale.currency}`;

    const timeOf = (date: Date): string => date.toLocaleTimeString($locale, { hour: "numeric", minute: "2-digit" });

    function dayWord(at: string): "today" | "yesterday" | undefined {
        const date = new Date(at);
        const now = new Date();
        if (date.toDateString() === now.toDateString()) return "today";
        const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        return date.toDateString() === before.toDateString() ? "yesterday" : undefined;
    }

    /** A row's time: "9:05 AM" for today, then "Yesterday", then "22 Dec" */
    function rowTime(at: string): string {
        const day = dayWord(at);
        if (day === "today") return timeOf(new Date(at));
        return day === "yesterday" ? words.yesterday() : dayOf(at, $locale);
    }

    /** "today 9:05 AM", "yesterday", "22 Dec" */
    function fullTime(at: string): string {
        const day = dayWord(at);
        if (day === "today") return words.todayAt({ time: timeOf(new Date(at)) });
        return day === "yesterday" ? words.yesterdayLower() : dayOf(at, $locale);
    }

    /** Where a sale stands, in the pill's word */
    function stateWord(sale: Sale): string {
        switch (sale.state) {
            case "paid":
                return words.toSend();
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

    const toBeSent = (sale: Sale): boolean => sale.state === "paid" || (sale.state === "partly_refunded" && !sale.sent);
    const isPaid = (sale: Sale): boolean =>
        sale.state === "paid" || sale.state === "sent" || sale.state === "partly_refunded";

    const nameOf = (sale: Sale): string => sale.buyer?.name ?? words.buyer();
    const numberOf = (sale: Sale): string => (sale.number === null ? "" : String(sale.number));
    const whatOf = (sale: Sale): string => itemsLine(sale) || (sales?.title ?? "");

    const totalsOf = (totals: { currency: string; amount: string }[]): string =>
        totals.length > 0
            ? totals.map((one) => `${one.amount} ${one.currency}`).join(" + ")
            : `0 ${sales?.currency ?? ""}`;

    async function message(sale: Sale) {
        const chatId = sale.buyer?.chatId;
        if (chatId) {
            // Loaded on the tap: the chat brings the whole connection stack with it
            const { openDirectChatRoom } = await import("../../Utils");
            if (await openDirectChatRoom(chatId)) onBack();
            return;
        }
        if (sale.contact) sheet = { kind: "contact", sale };
    }

    async function copy(value: string) {
        try {
            await navigator.clipboard.writeText(value);
            copied = true;
        } catch (error) {
            console.warn("Could not copy", error);
        }
    }

    function closeSheet() {
        sheet = undefined;
        copied = false;
    }

    /** Every sale of the page, not only the ones on screen */
    async function exportFile() {
        if (exporting || !sales) return;
        exporting = true;
        try {
            const all = await read({ all: true });
            if (!all) throw new Error("The sales could not be read");
            const head = [
                words.csvOrder(),
                words.csvDate(),
                words.csvBuyer(),
                words.csvItems(),
                words.csvAmount(),
                words.csvCurrency(),
                words.csvStatus(),
                words.csvNote(),
                words.csvContact(),
                words.csvTest(),
            ];
            const row = (sale: Sale, test: boolean): string[] => [
                numberOf(sale),
                new Date(sale.at).toLocaleString($locale),
                sale.buyer?.name ?? "",
                (sale.lines ?? []).map((line) => `${line.qty} x ${line.name}`).join("; ") || (sale.page ?? all.title),
                sale.amount,
                sale.currency,
                stateWord(sale),
                sale.note ?? "",
                sale.contact ?? "",
                test ? words.csvYes() : "",
            ];
            const rows = [
                head,
                ...all.live.orders.map((sale) => row(sale, false)),
                ...all.test.orders.map((sale) => row(sale, true)),
            ];
            const named = [words.title(), ...(all.title ? [all.title] : []), new Date().toISOString().slice(0, 10)];
            saveFile(`${named.join(" - ")}.csv`, csvOf(rows));
        } catch (error) {
            console.warn("Could not export the sales", error);
            warningMessageStore.addWarningMessage(words.exportFailed());
        } finally {
            // eslint-disable-next-line require-atomic-updates
            exporting = false;
        }
    }

    let groups: { kind: "live" | "test"; list: SalesList }[] = [];
    $: groups = sales
        ? [
              { kind: "live" as const, list: sales.live },
              { kind: "test" as const, list: sales.test },
          ].filter((group) => group.list.orders.length > 0)
        : [];
    $: shown = groups.flatMap((group) => group.list.orders);
    // A computer always has one order open beside the list; a phone only the one tapped
    $: detail =
        shown.find((sale) => sale.id === chosen) ??
        (marked && marked.sale.id === chosen ? marked.sale : narrow ? undefined : shown[0]);
    $: detailIsTest =
        !!detail &&
        (!!sales?.test.orders.some((sale) => sale.id === detail?.id) || (marked?.sale.id === detail.id && marked.test));
    $: filtered = filter !== "all" || query.trim() !== "";

    function portal(node: HTMLElement) {
        document.body.appendChild(node);
        return {
            destroy() {
                if (node.parentNode) node.parentNode.removeChild(node);
            },
        };
    }

    // Escape steps back: an open sheet answers first, then the order on a phone, then the screen
    function onKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || sheet) return;
        event.stopPropagation();
        if (narrow && chosen) chosen = undefined;
        else onBack();
    }

    const typing = (on: boolean) => inputFormFocusStore.set(on);

    onMount(() => {
        narrowQuery?.addEventListener?.("change", resized);
        open().catch((error) => console.error(error));
    });
    onDestroy(() => {
        gone = true;
        if (waiting) clearTimeout(waiting);
        narrowQuery?.removeEventListener?.("change", resized);
        typing(false);
    });
</script>

<svelte:window on:keydown|capture={onKeydown} />

<div
    class="sl-panel pointer-events-auto"
    class:narrow
    role="dialog"
    aria-label={words.title()}
    data-testid="pageSales"
    use:portal
>
    {#if narrow}<span class="sl-handle" />{/if}
    <header class="sl-head">
        {#if narrow}
            <button
                type="button"
                class="sl-round"
                aria-label={jobId ? text.backToApps() : $LL.chat.brick.bricks()}
                data-testid="salesBack"
                on:click={() => (chosen ? (chosen = undefined) : onBack())}
                ><span class="sl-backmark"><IconChevronLeft font-size="20" /></span></button
            >
        {:else}
            <span class="sl-mark"><IconBuildingStore font-size="26" /></span>
        {/if}
        <div class="sl-tx">
            <h2>{words.title()}</h2>
            {#if !narrow && sales?.title}<span class="sl-m"><bdi>{sales.title}</bdi></span>{/if}
        </div>
        {#if narrow}
            <button
                type="button"
                class="sl-round"
                aria-label={words.search()}
                aria-pressed={searching}
                data-testid="salesSearchOpen"
                on:click={toggleSearch}><IconSearch font-size="19" /></button
            >
        {:else}
            <button
                type="button"
                class="sl-export"
                disabled={!sales || exporting}
                data-testid="salesExport"
                on:click={() => void exportFile()}><IconDownload font-size="17" />{words.export()}</button
            >
            <button type="button" class="sl-round" aria-label={words.close()} data-testid="salesClose" on:click={onBack}
                ><IconX font-size="20" /></button
            >
        {/if}
    </header>

    {#if failed}
        <p class="sl-bad" data-testid="salesFailed">{words.loadFailed()}</p>
        <div>
            <PageButton tall testId="salesTryAgain" on:click={() => void load()}>{text.tryAgain()}</PageButton>
        </div>
    {:else if !sales}
        <p class="sl-m">{text.loading()}</p>
    {:else}
        {#if sales.stats && !(narrow && detail)}
            <div class="sl-stats">
                <div class="sl-stat" data-testid="salesStats-today">
                    <span class="sl-m">{words.todayCard()}</span>
                    <bdi class="sl-big">{totalsOf(sales.stats.today.totals)}</bdi>
                    {#if !narrow}<span class="sl-m">{words.orderCount({ count: sales.stats.today.count })}</span>{/if}
                </div>
                {#if !narrow}
                    <div class="sl-stat" data-testid="salesStats-week">
                        <span class="sl-m">{words.thisWeek()}</span>
                        <bdi class="sl-big">{totalsOf(sales.stats.week.totals)}</bdi>
                        <span class="sl-m">{words.orderCount({ count: sales.stats.week.count })}</span>
                    </div>
                {/if}
                <div class="sl-stat" data-testid="salesStats-tosend">
                    <span class="sl-m">{words.toSend()}</span>
                    <span class="sl-big">{sales.stats.toSend.count}</span>
                    {#if !narrow && sales.stats.toSend.oldest}
                        <span class="sl-m">{words.oldestFrom({ when: fullTime(sales.stats.toSend.oldest) })}</span>
                    {/if}
                </div>
            </div>
        {/if}

        <div class="sl-cols">
            {#if !(narrow && detail)}
                <div class="sl-list">
                    {#if !narrow || searching}
                        <label class="sl-search">
                            <IconSearch font-size="18" />
                            <input
                                type="search"
                                placeholder={words.searchHint()}
                                aria-label={words.searchHint()}
                                value={query}
                                data-testid="salesSearch"
                                on:input={(event) => search(event.currentTarget.value)}
                                on:focus={() => typing(true)}
                                on:blur={() => typing(false)}
                            />
                        </label>
                    {/if}
                    <div class="sl-chips">
                        {#each FILTERS as one (one)}
                            <button
                                type="button"
                                class="sl-chip"
                                class:on={filter === one}
                                aria-pressed={filter === one}
                                data-testid="salesFilter-{one}"
                                on:click={() => choose(one)}
                            >
                                {#if one === "all"}{words.all()}
                                {:else if one === "tosend"}{words.toSend()}{sales.stats && sales.stats.toSend.count > 0
                                        ? ` ${sales.stats.toSend.count}`
                                        : ""}
                                {:else if one === "sent"}{words.sent()}
                                {:else}{words.refunded()}{/if}
                            </button>
                        {/each}
                    </div>

                    {#if groups.length === 0}
                        <p class="sl-m sl-none" data-testid="salesNone">
                            {filtered ? words.nothingFound() : words.none()}
                        </p>
                    {/if}
                    {#each groups as group (group.kind)}
                        {#if group.kind === "test"}
                            <div class="sl-section" data-testid="salesGroup-test">
                                <h3>{words.testOrders()}</h3>
                                <span class="sl-m">{words.testNote()}</span>
                            </div>
                        {/if}
                        {#each group.list.orders as sale (sale.id)}
                            <button
                                type="button"
                                class="sl-row"
                                class:on={!narrow && detail?.id === sale.id}
                                data-testid="sale"
                                data-kind={group.kind}
                                on:click={() => (chosen = sale.id)}
                            >
                                <span class="sl-face">
                                    {#if sale.buyer && sale.buyer.woka.length > 0}
                                        <WokaImage selectedTextures={{}} layers={sale.buyer.woka} canvasSize={40} />
                                    {:else}
                                        <IconUser font-size="20" />
                                    {/if}
                                </span>
                                <span class="sl-tx">
                                    <span class="sl-t"><bdi>{nameOf(sale)}</bdi></span>
                                    <span class="sl-m" data-testid="saleLines">{whatOf(sale)}</span>
                                    {#if sale.refundUnread}
                                        <span class="sl-m" data-testid="saleRefundUnread">{words.refundUnread()}</span>
                                    {/if}
                                    {#if narrow}<span class="sl-m">{rowTime(sale.at)}</span>{/if}
                                </span>
                                <span class="sl-end">
                                    <bdi class="sl-b">{money(sale)}</bdi>
                                    <span class="sl-pill {sale.state}" data-testid="saleState">{stateWord(sale)}</span>
                                </span>
                            </button>
                        {/each}
                        {#if group.list.next}
                            <div>
                                <PageButton
                                    tall
                                    disabled={busy}
                                    testId="salesEarlier"
                                    on:click={() => void earlier(group.kind)}>{words.earlier()}</PageButton
                                >
                            </div>
                        {/if}
                    {/each}

                    {#if sales.items.length > 0}
                        <div class="sl-section" data-testid="salesItems"><h3>{words.items()}</h3></div>
                        {#each sales.items as item (item.id)}
                            <div class="sl-card sl-line" data-testid="salesItem">
                                <span class="sl-tx">
                                    <span class="sl-t"><bdi>{item.name}</bdi></span>
                                    <span class="sl-m"
                                        ><bdi>{item.amount} {sales.currency}</bdi>{item.soldOut
                                            ? ` · ${words.soldOut()}`
                                            : ""}</span
                                    >
                                </span>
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

                    {#if jobId}
                        <div class="sl-card sl-line" data-testid="salesPage">
                            <span class="sl-tx">
                                <span class="sl-t"><bdi>{sales.title}</bdi></span>
                                <span class="sl-m"
                                    >{sales.active
                                        ? sales.takesPayments
                                            ? words.takingPayments()
                                            : words.notTaking()
                                        : words.stopped()}</span
                                >
                            </span>
                            {#if sales.active && onStop}
                                <PageButton tall disabled={busy} testId="salesStop" on:click={() => void stop()}
                                    >{text.pages.stop()}</PageButton
                                >
                            {/if}
                        </div>
                    {/if}
                    <p class="sl-m" data-testid="salesFoot">
                        {words.footer()}
                        {#if !sales.refundsReported}<span data-testid="salesNoRefunds">{words.noRefunds()}</span>{/if}
                    </p>
                </div>
            {/if}

            {#if detail}
                <div class="sl-detail" data-testid="saleDetail">
                    <div class="sl-line">
                        <span class="sl-face">
                            {#if detail.buyer && detail.buyer.woka.length > 0}
                                <WokaImage selectedTextures={{}} layers={detail.buyer.woka} canvasSize={46} />
                            {:else}
                                <IconUser font-size="22" />
                            {/if}
                        </span>
                        <span class="sl-tx">
                            <span class="sl-name"><bdi>{nameOf(detail)}</bdi></span>
                            <span class="sl-m"
                                >{detail.number === null
                                    ? fullTime(detail.at)
                                    : words.orderNumber({
                                          number: numberOf(detail),
                                          when: fullTime(detail.at),
                                      })}</span
                            >
                            {#if detail.page}
                                <span class="sl-m" data-testid="saleFrom"><bdi>{detail.page}</bdi></span>
                            {/if}
                        </span>
                    </div>
                    <div class="sl-lines">
                        {#each detail.lines ?? [] as line, index (index)}
                            <div class="sl-pay">
                                <bdi>{line.qty > 1 ? `${line.qty} ${line.name}` : line.name}</bdi>
                                <bdi>{line.amount} {detail.currency}</bdi>
                            </div>
                        {/each}
                        <div class="sl-pay sl-sum">
                            <span>{isPaid(detail) ? words.totalPaid() : words.total()}</span>
                            <bdi>{money(detail)}</bdi>
                        </div>
                    </div>
                    <!-- Beside the list a waiting or sent order says so in its row and its button -->
                    {#if narrow || (detail.state !== "paid" && detail.state !== "sent")}
                        <span class="sl-pill sl-own {detail.state}">{stateWord(detail)}</span>
                    {/if}
                    {#if detailIsTest}<p class="sl-m">{words.testSale()}</p>{/if}
                    {#if detail.refundUnread}
                        <p class="sl-m" data-testid="saleRefundCheck">{words.refundUnread()}</p>
                    {/if}
                    {#if detail.note}
                        <div class="sl-card" data-testid="saleNote">
                            <span class="sl-m">{words.noteFrom({ name: `\u2068${nameOf(detail)}\u2069` })}</span>
                            <span dir="auto">{detail.note}</span>
                        </div>
                    {/if}
                    {#if detail.contact}
                        <p class="sl-m" data-testid="saleContact">
                            {words.contact({ contact: `\u2068${detail.contact}\u2069` })}
                        </p>
                    {/if}
                    <span class="sl-gap" />
                    {#if toBeSent(detail)}
                        <button
                            type="button"
                            class="sl-main"
                            disabled={busy}
                            data-testid="saleMarkSent"
                            on:click={() => detail && void mark(detail, true)}>{words.markSent()}</button
                        >
                    {:else if detail.sent && detail.state !== "refunded" && justSent.has(detail.id)}
                        <button
                            type="button"
                            class="sl-second"
                            disabled={busy}
                            data-testid="saleUndoSent"
                            on:click={() => detail && void mark(detail, false)}>{words.undoSent()}</button
                        >
                    {/if}
                    <div class="sl-acts">
                        <button
                            type="button"
                            class="sl-second"
                            disabled={!detail.buyer?.chatId && !detail.contact}
                            title={!detail.buyer?.chatId && !detail.contact ? words.noWay() : undefined}
                            data-testid="saleMessage"
                            on:click={() => detail && void message(detail)}>{words.message()}</button
                        >
                        {#if isPaid(detail)}
                            <button
                                type="button"
                                class="sl-second"
                                data-testid="saleRefund"
                                on:click={() => detail && (sheet = { kind: "refund", sale: detail })}
                                >{words.refund()}</button
                            >
                        {/if}
                    </div>
                    {#if !detail.buyer?.chatId && !detail.contact}
                        <p class="sl-m" data-testid="saleNoWay">{words.noWay()}</p>
                    {/if}
                </div>
            {/if}
        </div>
    {/if}
</div>

{#if sheet?.kind === "refund"}
    <AppSheet
        title={words.refundTitle({ number: numberOf(sheet.sale) })}
        sub={sheet.sale.app ? words.refundThere({ app: sheet.sale.app }) : words.refundThereGone()}
        onClose={closeSheet}
        testId="refundSheet"
    >
        {#if sheet.sale.ref}<p class="sl-ref" data-testid="refundRef"><bdi>{sheet.sale.ref}</bdi></p>{/if}
        <p class="sl-m">
            {!sheet.sale.app
                ? words.refundNotShownGone()
                : sheet.sale.reported ?? sales?.refundsReported
                ? words.refundShows({ app: sheet.sale.app })
                : words.refundNotShown({ app: sheet.sale.app })}
        </p>
        <svelte:fragment slot="buttons">
            <PageButton tall testId="refundClose" on:click={closeSheet}>{words.close()}</PageButton>
            {#if sheet?.sale.ref}
                <PageButton tall go testId="refundCopy" on:click={() => sheet?.sale.ref && void copy(sheet.sale.ref)}
                    >{copied ? words.copied() : words.copyRef()}</PageButton
                >
            {/if}
        </svelte:fragment>
    </AppSheet>
{:else if sheet?.kind === "contact"}
    <AppSheet
        title={words.contactTitle({ name: `\u2068${nameOf(sheet.sale)}\u2069` })}
        onClose={closeSheet}
        testId="contactSheet"
    >
        <p class="sl-ref"><bdi>{sheet.sale.contact}</bdi></p>
        <svelte:fragment slot="buttons">
            <PageButton tall testId="contactClose" on:click={closeSheet}>{words.close()}</PageButton>
            <PageButton tall go testId="contactCopy" on:click={() => void copy(sheet?.sale.contact ?? "")}
                >{copied ? words.copied() : words.copy()}</PageButton
            >
        </svelte:fragment>
    </AppSheet>
{/if}

<style>
    .sl-panel {
        position: fixed;
        z-index: 2900;
        inset-block: 96px 16px;
        inset-inline-end: 16px;
        width: min(860px, calc(100vw - 32px));
        display: flex;
        flex-direction: column;
        gap: 16px;
        box-sizing: border-box;
        padding: 20px 22px;
        border: 1px solid rgba(167, 139, 250, 0.18);
        border-radius: 26px;
        background: linear-gradient(160deg, rgb(31 28 47 / 0.97), rgb(21 18 31 / 0.98));
        color: #fff;
    }
    .sl-panel.narrow {
        inset-block: min(18vh, 150px) 0;
        inset-inline: 0;
        width: auto;
        gap: 12px;
        padding: 10px 14px calc(14px + env(safe-area-inset-bottom));
        border-radius: 26px 26px 0 0;
    }
    .sl-handle {
        flex: none;
        width: 40px;
        height: 5px;
        margin: 0 auto;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.24);
    }
    .sl-head {
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
    }
    .sl-head h2 {
        margin: 0;
        font-size: 22px;
        font-weight: 800;
        text-transform: none;
        letter-spacing: normal;
        color: #fff;
    }
    .sl-backmark {
        display: flex;
    }
    :global([dir="rtl"]) .sl-backmark {
        transform: scaleX(-1);
    }
    .sl-mark {
        display: flex;
        color: #b9a6ff;
    }
    .sl-round,
    .sl-export,
    .sl-chip,
    .sl-second {
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .sl-round {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: 44px;
        height: 44px;
        padding: 0;
        border-radius: 50%;
    }
    .sl-export {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 36px;
        padding: 0 16px;
        border-radius: 999px;
        font-size: 14px;
    }
    .sl-bad {
        margin: 0;
        color: #ff8a7a;
    }
    .sl-stats {
        display: flex;
        flex: none;
        gap: 10px;
    }
    .sl-stat,
    .sl-card,
    .sl-detail {
        border: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(255, 255, 255, 0.05);
    }
    .sl-stat {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        padding: 12px 16px;
        border-radius: 18px;
    }
    .sl-big {
        font-size: 24px;
        font-weight: 700;
        line-height: 1.25;
        overflow-wrap: anywhere;
    }
    .sl-cols {
        display: flex;
        flex: 1;
        gap: 16px;
        min-height: 0;
    }
    .sl-list,
    .sl-detail {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow-y: auto;
        scrollbar-width: none;
    }
    .sl-list {
        flex: 1;
        gap: 8px;
        min-width: 0;
    }
    .sl-detail {
        flex: none;
        gap: 12px;
        width: 330px;
        box-sizing: border-box;
        padding: 18px;
        border-radius: 20px;
    }
    .narrow .sl-detail {
        flex: 1;
        width: auto;
    }
    .sl-search {
        display: flex;
        flex: none;
        align-items: center;
        gap: 10px;
        height: 44px;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.32);
        color: rgba(255, 255, 255, 0.5);
    }
    .sl-search input {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: none;
        background: transparent;
        font: inherit;
        font-size: 14px;
        color: #fff;
    }
    .sl-search:focus-within {
        border-color: rgba(167, 139, 250, 0.6);
    }
    .sl-chips {
        display: flex;
        flex: none;
        gap: 8px;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .sl-chip {
        flex: none;
        height: 36px;
        padding: 0 16px;
        border-radius: 999px;
        font-size: 14px;
        white-space: nowrap;
    }
    .sl-chip.on,
    .sl-main {
        border-color: transparent;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .sl-none {
        padding: 12px 4px;
    }
    .sl-section {
        display: flex;
        flex: none;
        flex-direction: column;
        padding: 8px 4px 0;
    }
    .sl-section h3 {
        margin: 0;
        font-size: 14px;
        font-weight: 700;
        text-transform: none;
        letter-spacing: normal;
        color: #fff;
    }
    .sl-row {
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 64px;
        padding: 8px 10px;
        border: 0;
        border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 14px;
        background: transparent;
        font: inherit;
        text-align: start;
        color: #fff;
        cursor: pointer;
    }
    .sl-row.on {
        background: rgba(134, 41, 252, 0.2);
    }
    .sl-face {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: 46px;
        height: 46px;
        overflow: hidden;
        border-radius: 50%;
        background: rgba(65, 86, 246, 0.28);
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
    .sl-name {
        font-size: 18px;
        font-weight: 700;
        overflow-wrap: anywhere;
    }
    .sl-m {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
        overflow-wrap: anywhere;
    }
    .sl-end {
        display: flex;
        flex: none;
        flex-direction: column;
        align-items: flex-end;
        gap: 4px;
    }
    .sl-b {
        font-size: 14.5px;
        font-weight: 700;
    }
    .sl-pill {
        padding: 3px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font-size: 12px;
        font-weight: 600;
    }
    .sl-own {
        align-self: flex-start;
    }
    .sl-pill.paid,
    .sl-pill.checking,
    .sl-pill.cant_confirm {
        background: rgba(245, 196, 81, 0.18);
        color: #fbe7b5;
    }
    .sl-pill.sent {
        background: rgba(74, 222, 128, 0.16);
        color: #d5f5df;
    }
    .sl-card {
        display: flex;
        flex: none;
        flex-direction: column;
        gap: 4px;
        padding: 11px 13px;
        border-radius: 14px;
        overflow-wrap: anywhere;
    }
    .sl-card.sl-line {
        flex-direction: row;
        align-items: center;
        gap: 12px;
    }
    .sl-line {
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
    }
    .sl-lines {
        display: flex;
        flex: none;
        flex-direction: column;
        gap: 9px;
        padding-top: 12px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 15px;
    }
    .sl-pay {
        display: flex;
        justify-content: space-between;
        gap: 12px;
    }
    .sl-sum {
        padding-top: 9px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        font-weight: 700;
    }
    .sl-gap {
        flex: 1;
    }
    .sl-main {
        flex: none;
        height: 48px;
        border: 0;
        border-radius: 999px;
        font: inherit;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .sl-second {
        flex: 1;
        min-height: 44px;
        padding: 0 14px;
        border-radius: 999px;
    }
    .sl-acts {
        display: flex;
        flex: none;
        gap: 8px;
    }
    .sl-ref {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        overflow-wrap: anywhere;
        user-select: all;
    }
    .sl-main,
    .sl-second,
    .sl-chip {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        text-align: center;
    }
    .narrow .sl-big {
        font-size: 20px;
    }
    .sl-panel button:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .sl-panel button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 1px;
    }
</style>
