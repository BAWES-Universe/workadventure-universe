/**
 * Which artifacts a person pointed at (game #1781). A bot works with its own artifacts and the ones made in the chat it is
 * in; another bot's artifact opens only when the PERSON put it in their own words: they pasted its link, or replied to its
 * card. Orbit then lets that one id through for its owner. Only what the person wrote counts: what a bot said, and what a
 * tool or a file's text mentioned, never does, so no page or message can talk a bot into opening something else.
 */

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Universe's share address, `<Orbit>/a/<id>`, in a message. */
const LINK = new RegExp(`https?://[^\\s<>"'()]+/a/(${UUID})(?![0-9a-z-])`, 'gi');
/** A card as a line of nearby chat, `::artifact:<id>:<version>:<kind>::<title>`. */
const CARD_LINE = new RegExp(`::artifact:(${UUID}):`, 'gi');
/** A card line that is the whole of a quoted message, with its version and title (the title may have been cut short). */
const QUOTED_CARD = new RegExp(`^::artifact:(${UUID}):(\\d{1,6})(?::(?:app|page|markdown|svg))?::(.+)$`, 'i');
/** What `withRepliedCard` adds under a reply to a card, so the id is still pointed at when the line is read back later. */
const REPLIED_NOTE = new RegExp(`\\(Replying to the card of the artifact [^\\n]*, artifact id (${UUID})\\.\\)`, 'gi');

/** The path of a share address, `/a/<id>`, and nothing after it but a slash. */
const SHARE_PATH = new RegExp(`^/a/(${UUID})/?$`, 'i');

/** A host and port written without a scheme ("orbit.example:8443/a/<id>"): the part before the colon is a host, not a scheme. */
const HOST_AND_PORT = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i;
/** An explicit scheme ("https:", "mailto:"). */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * An address as written: whole, or without its scheme ("orbit.example/a/<id>", "orbit.example:8443/a/<id>"). Hosts without
 * a dot (localhost) count too. A scheme the address names stays its own, so a non-web one is still turned away by the caller.
 */
function asUrl(value: string): URL | undefined {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const named = SCHEME.test(trimmed) && !HOST_AND_PORT.test(trimmed);
    try {
        return new URL(named ? trimmed : `https://${trimmed.replace(/^\/\//, '')}`);
    } catch {
        return undefined;
    }
}

/** A path with no slash at its end, as artifactLink joins it ("/orbit/" and "/orbit" are one base; "/" is none). */
function basePath(pathname: string): string {
    return pathname.replace(/\/+$/, '');
}

/**
 * The artifact a Universe share address opens, when it is one: `<Orbit>/a/<id>` on one of this bot server's own Orbit
 * addresses (under Orbit's own path, when it has one), with or without its query or fragment. That page only holds a frame around the artifact, so read as a web page
 * it gives a bot nothing but a title: an address it names is read with the artifact reader instead (10 Dec, a pasted link
 * read as a page). Only these Orbit addresses count (see AdminApiService.orbitUrls): the same path on any other site is
 * that site's page, and stays one. Orbit still decides who may read it; this only says which reader to use.
 */
export function universeArtifactIdOf(url: string | undefined | null, orbitUrls: string | readonly (string | undefined | null)[] | undefined | null): string | undefined {
    if (!url || !orbitUrls) return undefined;
    const parsed = asUrl(url);
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return undefined;
    for (const orbit of typeof orbitUrls === 'string' ? [orbitUrls] : orbitUrls) {
        const base = orbit ? asUrl(orbit) : undefined;
        if (!base || base.origin === 'null' || base.origin !== parsed.origin) continue;
        // Orbit may live under a path ("https://orbit.example/orbit"): its share address is then "/orbit/a/<id>".
        const prefix = basePath(base.pathname);
        if (prefix && !parsed.pathname.startsWith(`${prefix}/`)) continue;
        const id = SHARE_PATH.exec(parsed.pathname.slice(prefix.length))?.[1];
        if (id) return id.toLowerCase();
    }
    return undefined;
}

/** Whether this is an artifact's id, as Orbit gives it (any case). */
export function isArtifactId(value: string): boolean {
    return new RegExp(`^${UUID}$`, 'i').test(value);
}

/** A person can point at a few at once; Orbit takes no more than this. */
export const MAX_POINTED_ARTIFACTS = 20;

/** The artifact ids a message names: a pasted share link or a card line, in the order they appear, each once. */
export function artifactIdsIn(text: string | undefined | null): string[] {
    if (!text) return [];
    // The note under a reply to a card names that card and nothing else: its title is the card's, not the person's words
    const own = text.replace(REPLIED_NOTE, '');
    const ids: string[] = [];
    for (const [pattern, within] of [[LINK, own], [CARD_LINE, own], [REPLIED_NOTE, text]] as const) {
        pattern.lastIndex = 0;
        for (const match of within.matchAll(pattern)) ids.push(match[1].toLowerCase());
    }
    return [...new Set(ids)];
}

/** The card a person replied to: what "Ask <bot> to change it" does, and any reply made to an artifact's card. */
export interface RepliedCard {
    id: string;
    version: number;
    title: string;
}

/** The card a nearby chat reply quotes, when what it quotes is a card. */
export function repliedCardOfQuote(quoted: string | undefined | null): RepliedCard | undefined {
    const found = quoted ? QUOTED_CARD.exec(quoted.trim()) : null;
    return found ? repliedCardOf({ id: found[1], version: Number(found[2]), title: found[3] }) : undefined;
}

/** The card in a direct message's `universe.artifact` field. */
export function repliedCardOf(field: unknown): RepliedCard | undefined {
    const id = artifactIdOfCard(field);
    if (!id) return undefined;
    const { version, title } = field as { version?: unknown; title?: unknown };
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || typeof title !== 'string') return undefined;
    const plain = title.replace(/[\s"]+/g, ' ').trim().slice(0, 120);
    return plain ? { id, version, title: plain } : undefined;
}

/** The person's words with which card they replied to under them, so "make it bigger" means that artifact and no other. */
export function withRepliedCard(text: string, card: RepliedCard): string {
    return `${text}\n(Replying to the card of the artifact "${card.title}", version ${card.version}, artifact id ${card.id}.)`;
}

/** The id a replied-to card carries: a direct message's `universe.artifact` field. */
export function artifactIdOfCard(field: unknown): string | undefined {
    const id = typeof field === 'object' && field !== null ? (field as { id?: unknown }).id : undefined;
    return typeof id === 'string' && new RegExp(`^${UUID}$`, 'i').test(id) ? id.toLowerCase() : undefined;
}

/**
 * What the person pointed at: in the messages they wrote in the recent window of this chat (the ones the bot reads), and the
 * card they replied to in this turn. The newest first, at most what Orbit takes. Lines the bot wrote are never read.
 */
export function pointedArtifactIds(history: ReadonlyArray<{ sender: 'bot' | 'person'; message: string }> | undefined, replied: readonly string[] = []): string[] {
    const ids: string[] = [...replied];
    for (let i = (history?.length ?? 0) - 1; i >= 0 && ids.length < MAX_POINTED_ARTIFACTS * 2; i--) {
        if (history![i].sender === 'person') ids.push(...artifactIdsIn(history![i].message));
    }
    return [...new Set(ids)].slice(0, MAX_POINTED_ARTIFACTS);
}
