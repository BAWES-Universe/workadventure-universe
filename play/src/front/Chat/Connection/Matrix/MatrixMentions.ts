import { MAX_AKA_LENGTH, shownMentions, type MentionedPerson, type ShownMention } from "../../Mentions/Mentions";

export const PILL_PREFIX = "https://matrix.to/#/";

/**
 * The people an event mentions, with their names in the room and which is the reader: only people the room knows by name (a mention of
 * someone who is not in it shows as the plain words).
 */
export function mentionsOfContent(
    content: Record<string, unknown>,
    nameOf: (userId: string) => string | undefined,
    myUserId: string | undefined
): ShownMention[] {
    const listed: unknown = (content["m.mentions"] as { user_ids?: unknown } | undefined)?.user_ids;
    if (!Array.isArray(listed)) return [];
    const people: MentionedPerson[] = [];
    for (const id of new Set<unknown>(listed)) {
        if (typeof id !== "string") continue;
        const name = nameOf(id);
        if (name) people.push({ id, name });
    }
    return shownMentions(people, myUserId);
}

/**
 * The mentioned people in the order their pills stand in the message's HTML form, then anyone with no pill: two people with one name
 * are told apart by the order of their "@Name" in the words, and the pills are what says which is which. A pill's label is only kept as
 * what the words may call that person (`aka`, for someone renamed since): the name drawn is always the room's own, so a pill that
 * is labelled as someone else shows no one else. The words themselves are not touched (their line breaks and code stay as written). Only real pill links count (code that spells one out does not).
 */
export function orderedByPills(html: string, mentions: readonly ShownMention[]): ShownMention[] {
    const template = document.createElement("template");
    template.innerHTML = html;
    const order = new Map<string, number>();
    const labels = new Map<string, string>();
    for (const link of template.content.querySelectorAll("a[href]")) {
        const href = link.getAttribute("href") ?? "";
        if (!href.startsWith(PILL_PREFIX)) continue;
        let id = href.slice(PILL_PREFIX.length).split("?")[0];
        try {
            id = decodeURIComponent(id);
        } catch {
            // Taken as written
        }
        if (order.has(id)) continue;
        order.set(id, order.size);
        const label = (link.textContent ?? "").trim().replace(/^@/, "");
        if (label) labels.set(id, label);
    }
    const rank = (mention: ShownMention) => {
        return order.get(mention.id) ?? order.size;
    };
    return mentions
        .map((mention, index) => ({ mention, index }))
        .sort((a, b) => rank(a.mention) - rank(b.mention) || a.index - b.index)
        .map(({ mention }) => {
            const label = labels.get(mention.id);
            return label && label !== mention.name && label.length <= MAX_AKA_LENGTH
                ? { ...mention, aka: label }
                : mention;
        });
}

/** Whether an event mentions this person, by its own list (never by what the words say). */
export function mentionsUser(content: Record<string, unknown>, userId: string | undefined): boolean {
    if (!userId) return false;
    const listed: unknown = (content["m.mentions"] as { user_ids?: unknown } | undefined)?.user_ids;
    return Array.isArray(listed) && listed.includes(userId);
}
