import { fill } from "../../../../i18n/library";
import { sharePanelWords } from "../../../../i18n/sharePanel";
import type { Creation } from "./api";

/** The colour of the dot beside a creation's state line. */
export type Tone = "on" | "checking" | "attention" | "plain";

/**
 * Who can see a creation, in the Share panel's words, so the card and the panel never disagree. A creation open to the
 * people of its chat only is not open to anyone from here, as the panel says outside that chat.
 */
export function stateOf(item: Creation, locale: string): { tone: Tone; text: string } {
    const words = sharePanelWords(locale);
    const { discover } = item;
    if (discover?.state === "on_discover") {
        const shelf = discover.shelf?.[locale.startsWith("ar") ? "ar" : "en"];
        return { tone: "on", text: shelf ? words.onDiscover + " · " + shelf : words.onDiscover };
    }
    if (discover?.state === "checking") return { tone: "checking", text: words.checking };
    if (discover?.state === "not_listed") return { tone: "attention", text: words.notListed };
    if (item.openScope === "link" || item.openScope === "public") {
        // A link that is on but has nothing published opens for nobody: the panel's words for that
        return { tone: "plain", text: item.published ? words.anyone : words.notPublished };
    }
    if (item.teams.length === 1) return { tone: "plain", text: fill(words.onlyYouAnd, { team: item.teams[0] }) };
    if (item.teams.length > 1)
        return {
            tone: "plain",
            text: fill(words.onlyYouAndTeams, { count: item.teams.length.toLocaleString(locale) }),
        };
    return { tone: "plain", text: words.justYou };
}

export const formatOf = (kind: string) => (kind === "app" || kind === "markdown" || kind === "svg" ? kind : "page");

/**
 * The Share panel's "You have newer changes": what the card's picture shows is a draft that nobody else sees yet. Said
 * beside the state line, so "On Discover" is never read as being about that draft.
 */
export const newerNote = (item: Creation, locale: string) =>
    item.newer ? sharePanelWords(locale).newerTitle : undefined;
