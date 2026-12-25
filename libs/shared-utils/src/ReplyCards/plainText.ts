import type { ReplyCard } from "./types";

/** Between the parts of a line. Neutral in every language, so the plain version reads the same in Arabic and English. */
const SEP = " · ";

const line = (...parts: (string | undefined)[]): string => parts.filter((part): part is string => !!part).join(SEP);

const head = (title: string | undefined): string[] => (title ? [title, ""] : []);

/**
 * The plain words of a card, as the Brick's text carries them: every fact, every destination link, nothing else.
 * It has no words of its own (no "from", no "rating"), so it needs no language. The bot server writes a card's segment
 * with this, and the game checks the segment against it: a card whose segment is not exactly this is shown as its text.
 * Copy, search, pins, read-aloud, "Show as text" and any other reader get this text, never both it and the card.
 */
export function plainText(card: ReplyCard): string {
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
                            item.link
                        )}`
                ),
            ].join("\n");
        case "compare":
            return [
                ...head(card.title),
                // The recommended column is named by its number (the same one its line below starts with), so the words say which one
                ...(card.best ? [line(`★ ${card.best.column + 1}`, card.best.reason), ""] : []),
                ...card.columns.flatMap((column, index) => [
                    `${index + 1}. ${line(column.title, column.source, column.link)}`,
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
                ...(card.link ? ["", card.link] : []),
            ].join("\n");
        case "colours":
            return [...head(card.title), ...card.colours.map((colour) => `- ${line(colour.name, colour.hex)}`)].join(
                "\n"
            );
        case "feature":
            return line(card.title, card.source, card.caption, card.link);
        case "rows":
            return [...head(card.title), ...card.rows.map((row) => `- ${line(row.label, row.caption, row.link)}`)].join(
                "\n"
            );
        case "universe":
            return line(card.label, card.link);
    }
}
