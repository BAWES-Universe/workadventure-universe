/**
 * The one line a Brick says when its owner is billed for extra usage (item 6, Khalid's yes, 27 Dec 2026). The price is the one the
 * admin typed, as Orbit sends it: no AI writes the number. The game draws the line in the person's language from the field.
 */
export const BILL_KEY = "universe.bill";

/** The card for a bill the person says is wrong: the game draws "Request assistance" and "Not now" from this field. */
export const BILL_ASK_KEY = "universe.bill_ask";

/** `words` are the person's own message: they go to the team with the bill, and only if the person taps. */
export function billAskContent(bill: { grantKey?: string; lotId?: string; until: string; price: string | null }, words: string): Record<string, unknown> {
    return {
        msgtype: "m.notice",
        body: "Ask the Universe team about this bill? Open Universe to ask.",
        [BILL_ASK_KEY]: { ...bill, words: words.slice(0, 1000) },
    };
}

export interface BillToSay {
  billKey: string;
  until: string;
  /** "$20" */
  price: string;
  priceCents: number;
}

/** A bill as Orbit sends it, or undefined when any part is missing. */
export function parseBillToSay(value: unknown): BillToSay | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { billKey, until, price, priceCents } = value as Partial<
    Record<keyof BillToSay, unknown>
  >;
  if (
    typeof billKey !== "string" ||
    !billKey ||
    typeof price !== "string" ||
    !price
  )
    return undefined;
  if (typeof until !== "string" || Number.isNaN(Date.parse(until)))
    return undefined;
  if (typeof priceCents !== "number" || !Number.isSafeInteger(priceCents))
    return undefined;
  return { billKey, until, price, priceCents };
}

/** The message: plain English for other apps, and the field the game draws it from. */
export function billContent(bill: BillToSay): Record<string, unknown> {
  const day = new Date(bill.until).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  return {
    msgtype: "m.text",
    body: `You have extra usage until ${day}. It's billed: ${bill.price}.`,
    [BILL_KEY]: { until: bill.until, price: bill.price },
  };
}
