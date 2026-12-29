import { quietLinks } from "@workadventure/shared-utils/src/ChatLinks/findLinks";
import type { ShortlistCard, ShortlistItem } from "@workadventure/shared-utils/src/ReplyCards";

// What a tap sends carries the card's names as the person's own message: a site name in one goes without a preview
const unpreviewed = (words: string): string => quietLinks(words, undefined, true);

/** The words of the person's own message when they tap "I prefer this": the template is localized, the names are the card's. */
export interface PickTemplates {
    pick: (values: { title: string }) => string;
    pickFrom: (values: { title: string; source: string }) => string;
    compare: (values: { titles: string }) => string;
}

/**
 * What a tap sends is what the card shows, and nothing on the card is cut: a title wraps onto as many lines as it needs (150 characters at
 * most, 72 for the shop's name), and a tap sends the full name. No word travels in the person's name that they could not read first.
 */
export const shownTitle = (item: ShortlistItem): string => item.title;
/** The shop's name as the card draws it, and as a tap sends it. */
export const shownSource = (item: ShortlistItem): string | undefined => item.source;

/** The fixed sentence of a tap, in the chat's language, built from the tapped item and nothing else. */
export function pickWords(item: ShortlistItem, say: PickTemplates): string {
    const source = shownSource(item);
    return unpreviewed(
        source ? say.pickFrom({ title: shownTitle(item), source }) : say.pick({ title: shownTitle(item) })
    );
}

export function compareWords(card: ShortlistCard, say: PickTemplates, locale: string): string {
    const names = card.items.map(shownTitle);
    let titles: string;
    try {
        titles = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
    } catch {
        titles = names.join(", ");
    }
    return unpreviewed(say.compare({ titles }));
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
