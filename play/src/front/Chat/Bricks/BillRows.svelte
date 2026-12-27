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

    let asked = new Set<string>();
    let asking: string | undefined;
    let failed: string | undefined;

    const keyOf = (bill: Bill): string => bill.grantKey ?? bill.lotId ?? "";

    async function ask(bill: Bill): Promise<void> {
        if (asking !== undefined) return;
        const key = keyOf(bill);
        asking = key;
        failed = undefined;
        try {
            await botApiService.requestAssistanceAboutBill(
                bill.grantKey ? { grantKey: bill.grantKey } : { lotId: bill.lotId ?? "" }
            );
            asked = new Set(asked).add(key);
        } catch (error) {
            console.error(error);
            failed = key;
        } finally {
            asking = undefined;
        }
    }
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
                disabled={asking !== undefined || asked.has(keyOf(bill))}
                on:click={() => ask(bill)}
            >
                {asked.has(keyOf(bill)) ? $LL.chat.usedUp.asked() : $LL.chat.usedUp.requestAssistance()}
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
