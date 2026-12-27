<script lang="ts">
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageRow from "../../external-modules/bots/components/page/PageRow.svelte";
    import { billDay } from "./Bill";
    import type { Bill } from "./Usage";

    /**
     * The person's bills on their Usage page (item 6): until when, the price the admin typed, and "Request assistance". The button
     * sends that one bill to the Universe team and nothing else. Nothing here says whether it was paid.
     */
    export let bills: Bill[];

    /** When each bill's button was tapped, for this visit to the page */
    let asked: Record<string, Date> = {};
    const busy = new Set<string>();
    let asking: string | undefined;
    let failed: string | undefined;

    const keyOf = (bill: Bill): string => bill.grantKey ?? bill.lotId ?? "";

    async function ask(bill: Bill): Promise<void> {
        const key = keyOf(bill);
        if (busy.size > 0) return;
        busy.add(key);
        asking = key;
        failed = undefined;
        await botApiService
            .requestAssistanceAboutBill(bill.grantKey ? { grantKey: bill.grantKey } : { lotId: bill.lotId ?? "" })
            .then(() => {
                asked = { ...asked, [key]: new Date() };
            })
            .catch((error) => {
                console.error(error);
                failed = key;
            });
        busy.delete(key);
        asking = undefined;
    }

    const clock = (at: Date, language: string): string =>
        at.toLocaleTimeString(language, { hour: "numeric", minute: "2-digit" });
</script>

{#each bills as bill (keyOf(bill))}
    <div data-testid="usageBill">
        <PageRow
            title={$LL.chat.brick.usage.billed({ day: billDay(bill.until, $locale) })}
            hint={bill.price ?? undefined}
        />
        <div class="ask">
            <PageButton
                testId="usageBillAsk"
                disabled={asking !== undefined || keyOf(bill) in asked}
                on:click={() => ask(bill)}
            >
                {keyOf(bill) in asked
                    ? $LL.chat.usedUp.askedToday({ time: clock(asked[keyOf(bill)], $locale) })
                    : $LL.chat.usedUp.requestAssistance()}
            </PageButton>
        </div>
        {#if failed === keyOf(bill)}
            <p class="bill-bad" data-testid="usageBillFailed">{$LL.chat.usedUp.askFailed()}</p>
        {/if}
    </div>
{/each}

<style>
    .bill-bad {
        margin: 0.25rem 0 0;
        font-size: 0.75rem;
        color: #fca5a5;
    }
</style>
