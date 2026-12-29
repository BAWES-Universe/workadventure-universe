import { quietLinks } from "../ChatLinks/findLinks";
import type { ReplyCard } from "./types";

/** Between the parts of a line. Neutral in every language, so the plain version reads the same in Arabic and English. */
const SEP = " · ";

const line = (...parts: (string | undefined)[]): string => parts.filter((part): part is string => !!part).join(SEP);

const head = (title: string | undefined): string[] => (title ? [title, ""] : []);

const code = (character: string): string => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;

/**
 * A destination as the words carry it: <link>, which the chat shows as a link with no preview, so an app that cannot draw
 * cards asks the site for nothing until the link is tapped. What would end the link early is written as its code, and a
 * link that ends in punctuation is closed with an empty "#" (the chat leaves final punctuation out of a link).
 */
function quiet(link: string | undefined): string | undefined {
    if (!link) return undefined;
    // `&lt;` and its like end a link too: the chat reads them as the characters they stand for
    const safe = link.replace(/[\s<>"'`()]/g, code).replace(/&(lt|gt|nbsp);/gi, "&$1%3B");
    if (!/[.,!?;:*_~]$/.test(safe)) return `<${safe}>`;
    // An empty "#" asks for the same page. A link that has a part after "#" already keeps it: its last character is coded
    return safe.includes("#") ? `<${safe.slice(0, -1)}${code(safe.slice(-1))}>` : `<${safe}#>`;
}

function words(card: ReplyCard, quiet: (link: string | undefined) => string | undefined): string {
    switch (card.kind) {
        case "shortlist":
            return [
                ...head(card.title),
                ...card.items.map(
                    (item, index) =>
                        `${index + 1}. ${line(
                            item.title,
                            item.source,
                            item.price,
                            item.rating === undefined ? undefined : `★ ${item.rating}`,
                            item.caption,
                            quiet(item.link)
                        )}`
                ),
            ].join("\n");
        case "compare":
            return [
                ...head(card.title),
                // The recommended column is named by its number (the same one its line below starts with), so the words say which one
                ...(card.best ? [line(`★ ${card.best.column + 1}`, card.best.reason), ""] : []),
                ...card.columns.flatMap((column, index) => [
                    `${index + 1}. ${line(column.title, column.source, quiet(column.link))}`,
                    ...card.rows.map((row) => `   - ${row.label}: ${row.values[index]}`),
                ]),
            ].join("\n");
        case "steps":
            return [
                ...head(card.title),
                ...card.steps.map(
                    (step) => `- ${step.state === "done" ? "✓" : step.state === "next" ? "→" : "○"} ${step.label}`
                ),
            ].join("\n");
        case "facts":
            return [
                ...head(card.title),
                ...card.facts.map((fact) => `- ${fact.label}: ${fact.value}`),
                ...(card.link ? ["", quiet(card.link) as string] : []),
            ].join("\n");
        case "colours":
            return [...head(card.title), ...card.colours.map((colour) => `- ${line(colour.name, colour.hex)}`)].join(
                "\n"
            );
        case "feature":
            return line(card.title, card.source, card.caption, quiet(card.link));
        case "rows":
            return [
                ...head(card.title),
                ...card.rows.map((row) => `- ${line(row.label, row.caption, quiet(row.link))}`),
            ].join("\n");
        case "universe":
            return line(card.label, quiet(card.link));
    }
}

/**
 * The plain words of a card, as the Brick's text carries them: every fact, every destination link, nothing else.
 * It has no words of its own (no "from", no "rating"), so it needs no language. The bot server writes a card's segment
 * with this, and the game checks the segment against it: a card whose segment is not exactly this is shown as its text.
 * Copy, search, pins, read-aloud, "Show as text" and any other reader get this text, never both it and the card.
 *
 * Nothing in these words is previewed: a chat also takes a bare shop name ("amazon.com") for a link, so one anywhere in
 * the words goes as <https://amazon.com> too, which opens the same site when tapped and asks it for nothing before that.
 */
export function plainText(card: ReplyCard): string {
    // Code too: these words are one piece of the message, and a chat pairs code marks across all of it
    return quietLinks(words(card, quiet), undefined, true);
}

/** The words as replies already in a chat carry them, with each destination bare. They are only read, never written. */
export function barePlainText(card: ReplyCard): string {
    return words(card, (link) => link);
}
