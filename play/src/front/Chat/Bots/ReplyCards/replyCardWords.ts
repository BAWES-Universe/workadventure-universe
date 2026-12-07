import type { ShortlistCard, ShortlistItem } from "@workadventure/shared-utils/src/ReplyCards";

/** The words of the person's own message when they tap Pick: the template is localized, the names are the card's. */
export interface PickTemplates {
    pick: (values: { title: string }) => string;
    pickFrom: (values: { title: string; source: string }) => string;
    compare: (values: { titles: string }) => string;
}

/**
 * What a tap sends is what the card shows, nothing more: a title may be written up to 150 characters, but the card draws and the tap
 * sends only this many (cut with "…"), so no words travel in the person's name that they could not see.
 */
export const SHOWN_TITLE_CHARS = 56;
export const SHOWN_SOURCE_CHARS = 40;
/** The longest site name drawn beside Open: when it is longer, the START is cut, so the end (the real domain) always shows. */
export const SHOWN_SITE_CHARS = 28;

const segmenter: { segment(input: string): Iterable<{ segment: string }> } | undefined =
    typeof Intl !== "undefined" && "Segmenter" in Intl
        ? new (
              Intl as unknown as {
                  Segmenter: new (locale?: string, options?: { granularity: string }) => {
                      segment(input: string): Iterable<{ segment: string }>;
                  };
              }
          ).Segmenter(undefined, { granularity: "grapheme" })
        : undefined;

function characters(text: string): string[] {
    return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
}

/** The first `max` characters of the text, with "…" when there was more. */
export function cutEnd(text: string, max: number): string {
    const all = characters(text);
    return all.length <= max
        ? text
        : `${all
              .slice(0, max - 1)
              .join("")
              .trimEnd()}…`;
}

/** The last `max` characters of the text, with "…" in front when there was more. */
export function cutStart(text: string, max: number): string {
    const all = characters(text);
    return all.length <= max
        ? text
        : `…${all
              .slice(all.length - (max - 1))
              .join("")
              .trimStart()}`;
}

/** The title as the card draws it, and as a tap sends it. */
export const shownTitle = (item: ShortlistItem): string => cutEnd(item.title, SHOWN_TITLE_CHARS);
/** The shop's name as the card draws it, and as a tap sends it. */
export const shownSource = (item: ShortlistItem): string | undefined =>
    item.source ? cutEnd(item.source, SHOWN_SOURCE_CHARS) : undefined;

export function pickWords(item: ShortlistItem, say: PickTemplates): string {
    const source = shownSource(item);
    return source ? say.pickFrom({ title: shownTitle(item), source }) : say.pick({ title: shownTitle(item) });
}

export function compareWords(card: ShortlistCard, say: PickTemplates, locale: string): string {
    const names = card.items.map(shownTitle);
    let titles: string;
    try {
        titles = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
    } catch {
        titles = names.join(", ");
    }
    return say.compare({ titles });
}

/** The site of an item's link, as the person would read it ("lumo-store.example"). Undefined for a link that is not a web address. */
export function siteOfLink(link: string | undefined): string | undefined {
    if (!link) return undefined;
    try {
        const url = new URL(link);
        return url.protocol === "https:" ? url.hostname.replace(/^www\./, "") : undefined;
    } catch {
        return undefined;
    }
}

/** The site as drawn beside Open: all of it, or its END when it is long ("…lumo-deals.example"), never its start alone. */
export function shownSite(site: string): string {
    return cutStart(site, SHOWN_SITE_CHARS);
}
