import {
    MAX_AKA_LENGTH,
    MAX_MENTIONS,
    shownMentions,
    type MentionedPerson,
    type ShownMention,
} from "../../Mentions/Mentions";

/**
 * @ mentions in a group chat, the way Matrix writes them (intentional mentions, MSC3952): the people picked are listed in
 * `m.mentions.user_ids`, so the server's own mention push rule tells them (and clients that know the field, like Element, light the
 * message up), and the words carry a pill, a link to the person, for clients that show one. The plain words keep "@Name".
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

function escapeText(text: string): string {
    return text.replace(/[&<>]/g, (char) => ESCAPES[char]);
}

/** What every Matrix pill's link starts with. */
export const PILL_PREFIX = "https://matrix.to/#/";

/** The link a Matrix pill points at, which is how clients tell a pill from any other link. */
export function pillHref(userId: string): string {
    return `${PILL_PREFIX}${encodeURIComponent(userId)}`;
}

const NAME_CHAR = /[\p{L}\p{N}_]/u;

/** Whether the words at `at` (length `length`) stand alone as a name: no letter, number or _ right before the @ or right after. */
function standsAlone(message: string, at: number, length: number): boolean {
    const before = at > 0 ? message[at - 1] : "";
    const after = message.slice(at + length, at + length + 1);
    return !NAME_CHAR.test(before) && !NAME_CHAR.test(after);
}

/**
 * What a message that mentions people adds to its content: the list of who (and, for a reply, the person replied to, as Element does),
 * and the words as HTML with each "@Name" as a pill. The words are the box's own (text already escaped, line breaks as newlines), so only the pills
 * and the line breaks change.
 */
export function mentionContent(
    message: string,
    mentions: readonly MentionedPerson[],
    repliedTo?: string
): { format: "org.matrix.custom.html"; formatted_body: string; "m.mentions": { user_ids: string[] } } {
    const ids: string[] = [];
    for (const mention of mentions) if (!ids.includes(mention.id) && ids.length < MAX_MENTIONS) ids.push(mention.id);
    if (repliedTo && !ids.includes(repliedTo) && ids.length < MAX_MENTIONS) ids.push(repliedTo);

    // Each person's first "@Name" that no pill covers yet, then the words put together in order
    const found: { at: number; text: string; id: string }[] = [];
    for (const mention of mentions) {
        if (!ids.includes(mention.id)) continue;
        const text = `@${escapeText(mention.name)}`;
        let from = 0;
        for (;;) {
            const at = message.indexOf(text, from);
            if (at < 0) break;
            if (
                standsAlone(message, at, text.length) &&
                !found.some((other) => at < other.at + other.text.length && other.at < at + text.length)
            ) {
                found.push({ at, text, id: mention.id });
                break;
            }
            from = at + 1;
        }
    }
    found.sort((a, b) => a.at - b.at);
    let html = "";
    let done = 0;
    for (const pill of found) {
        html += `${message.slice(done, pill.at)}<a href="${pillHref(pill.id)}">${pill.text}</a>`;
        done = pill.at + pill.text.length;
    }
    html += message.slice(done);
    // The box's own line breaks are newlines by now: HTML needs them as <br>
    html = html.replace(/\r?\n/g, "<br>");
    return { format: "org.matrix.custom.html", formatted_body: html, "m.mentions": { user_ids: ids } };
}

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
        if (people.length === MAX_MENTIONS) break;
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
