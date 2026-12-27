import { writable } from "svelte/store";
import { botIdFromChatId } from "../Bots/BotChatStatus";

/** "31 December", as the bill lines say a day. */
export function billDay(until: string, locale: string | undefined): string {
    const day = new Date(until);
    if (Number.isNaN(day.getTime())) return "";
    return day.toLocaleDateString(locale?.toLowerCase().startsWith("en") ? "en-GB" : locale, {
        day: "numeric",
        month: "long",
    });
}

/** The bill a Brick's direct message carries (`universe.bill`), or undefined. Only a Brick's own message counts. */
export function readBill(
    sender: string | null | undefined,
    content: Record<string, unknown>
): { until: string; price: string } | undefined {
    const value = content["universe.bill"];
    if (!botIdFromChatId(sender) || !value || typeof value !== "object") return undefined;
    const { until, price } = value as { until?: unknown; price?: unknown };
    if (typeof until !== "string" || Number.isNaN(Date.parse(until))) return undefined;
    if (typeof price !== "string" || !/^\$[\d,]{1,12}(\.\d{2})?$/.test(price)) return undefined;
    return { until, price };
}

/** The card for a bill the person says is wrong (`universe.bill_ask`). */
export interface BillAsk {
    grantKey?: string;
    lotId?: string;
    /** What the person wrote: it goes to the team with the bill, only if they tap */
    words: string;
}

export function readBillAsk(sender: string | null | undefined, content: Record<string, unknown>): BillAsk | undefined {
    const value = content["universe.bill_ask"];
    if (!botIdFromChatId(sender) || content.msgtype !== "m.notice" || !value || typeof value !== "object") {
        return undefined;
    }
    const { grantKey, lotId, words } = value as { grantKey?: unknown; lotId?: unknown; words?: unknown };
    const id = (key: unknown) => (typeof key === "string" && key && key.length <= 300 ? key : undefined);
    if (!id(grantKey) && !id(lotId)) return undefined;
    return {
        ...(id(grantKey) ? { grantKey: id(grantKey) } : { lotId: id(lotId) }),
        words: typeof words === "string" ? words.slice(0, 1000) : "",
    };
}

/** What was tapped on each card, kept while the game is open so a redrawn timeline shows it. */
function answers() {
    const store = writable(new Map<string, { askedAt?: Date; declined?: boolean }>());
    return {
        subscribe: store.subscribe,
        set: (messageId: string, answer: { askedAt?: Date; declined?: boolean }) =>
            store.update((map) => new Map(map).set(messageId, answer)),
    };
}
export const billAnswers = answers();
