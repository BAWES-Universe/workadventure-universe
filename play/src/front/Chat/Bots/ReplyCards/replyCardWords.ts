import type { ShortlistCard, ShortlistItem } from "@workadventure/shared-utils/src/ReplyCards";

/** The words of the person's own message when they tap Pick: the template is localized, the names are the card's. */
export interface PickTemplates {
    pick: (values: { title: string }) => string;
    pickFrom: (values: { title: string; source: string }) => string;
    compare: (values: { titles: string }) => string;
}

export function pickWords(item: ShortlistItem, say: PickTemplates): string {
    return item.source ? say.pickFrom({ title: item.title, source: item.source }) : say.pick({ title: item.title });
}

export function compareWords(card: ShortlistCard, say: PickTemplates, locale: string): string {
    const names = card.items.map((item) => item.title);
    let titles: string;
    try {
        titles = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
    } catch {
        titles = names.join(", ");
    }
    return say.compare({ titles });
}

/** The site of an item's link, as the person would read it ("lumo-store.example"): what "Open" shows beside it. Undefined for a link that is not a web address. */
export function siteOfLink(link: string | undefined): string | undefined {
    if (!link) return undefined;
    try {
        const url = new URL(link);
        return url.protocol === "https:" ? url.hostname.replace(/^www\./, "") : undefined;
    } catch {
        return undefined;
    }
}
