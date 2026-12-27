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
