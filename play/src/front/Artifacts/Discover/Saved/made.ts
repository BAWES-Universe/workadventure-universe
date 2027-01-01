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
    // A link with nothing published opens for nobody, so the page reads as one that is not shared, as the panel says
    if ((item.openScope === "link" || item.openScope === "public") && item.published)
        return { tone: "plain", text: words.anyone };
    if (item.teams.length === 1) return { tone: "plain", text: fill(words.onlyYouAnd, { team: item.teams[0] }) };
    if (item.teams.length > 1)
        return {
            tone: "plain",
            text: fill(words.onlyYouAndTeams, { count: item.teams.length.toLocaleString(locale) }),
        };
    return { tone: "plain", text: words.justYou };
}

export const formatOf = (kind: string) => (kind === "app" || kind === "markdown" || kind === "svg" ? kind : "page");
