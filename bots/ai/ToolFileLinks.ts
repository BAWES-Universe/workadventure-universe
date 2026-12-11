/**
 * Which links in a tool's answer are a file the tool handed over (a song, a picture it made), as against a link that is only part of what it read.
 *
 * A tool's answer is for the Brick to read. Only a file the tool handed over is attached to the reply (direct message) or sent into the chat (bubble):
 * a link that is the whole value of a field (`{ audio_url: "https://…/song.mp3" }`, one entry of a list of files), or the one bare link of a short sentence
 * with no markup in it ("Your song is ready: https://…/song.mp3"). A link inside text the tool read (a pull request's description, an email, a page's
 * markup, a comment's badges and buttons) is never sent: it was not made for the person, and one pull request page alone carries dozens of them. A field that is only decoration (an avatar, an icon, a logo, a badge, a thumbnail) is never a file either,
 * whatever it holds. This is how the standard tool protocols draw it: what a tool returns for people to see is a typed file or image part, and text is for the model.
 */

const MEDIA_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mp3', 'wav', 'ogg']);
/** A field named for a decoration, or inside one (an avatar, a profile): what it holds is never a file the tool made. */
const DECORATION = /(avatar|icon|logo|badge|thumb|favicon|emoji|gravatar|profile)/i;
/**
 * How deep one document is read (as before), and how many JSON texts inside one another (an MCP text part that holds JSON). A JSON text is a
 * document of its own: it starts again at the top, so the MCP wrapper does not use up the levels of what the tool answered.
 */
const MAX_DEPTH = 4;
const MAX_JSON_HOPS = 2;
/** A text longer than this is not read as JSON: a file's answer is small, a page is not. */
const MAX_JSON_CHARS = 2_000_000;

/** A sentence this long is text the tool read, not a line that says where a file is. */
const MAX_SENTENCE_CHARS = 400;
/** Markup: a picture or link written in HTML or markdown, which a page or a comment holds and a tool's own sentence does not. */
const MARKUP = /<|!\[|\]\(|[{}]|srcset|src=|href=/i;

/** The link without its #fragment, when it is an address with a media ending; null for anything else. */
function mediaUrl(text: string): string | null {
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(text)) return null;
    const bare = text.split('#')[0];
    try {
        const ext = new URL(bare).pathname.match(/\.(\w+)$/)?.[1]?.toLowerCase();
        return ext && MEDIA_EXTENSIONS.has(ext) ? bare : null;
    } catch {
        return null;
    }
}

/** The media link a whole value is, or null when it is anything else (text that has a link inside it is not one). */
function wholeMediaUrl(value: string): string | null {
    return mediaUrl(value.trim());
}

/** The one media link of a short sentence with no markup in it, or null (none, or more than one: that is a list the tool read). */
function sentenceMediaUrl(value: string): string | null {
    const text = value.trim();
    if (text.length > MAX_SENTENCE_CHARS || MARKUP.test(text)) return null;
    const links = new Set<string>();
    for (const found of text.match(/https?:\/\/[^\s"'<>]+/gi) ?? []) {
        const link = mediaUrl(found.replace(/[.,;:!?)\]}]+$/, ''));
        if (link) links.add(link);
    }
    return links.size === 1 ? [...links][0] : null;
}

/** The links of the files a tool's answer hands over, once each, in the order they are met. Handles a link, a field, a list and an MCP answer's JSON text. */
export function fileLinksOf(result: unknown): string[] {
    const found: string[] = [];
    const seen = new Set<string>();
    // The tool's own words (the answer as text, or the text parts of an MCP answer) are the only place a sentence may name a file: a line inside what the tool READ
    // (a comment, an email, a search hit, a chat line, a page) was written by someone else and is never one
    const own = new Set<string>();
    const parts = Array.isArray(result) ? result : typeof result === 'object' && result !== null && Array.isArray((result as { content?: unknown }).content) ? (result as { content: unknown[] }).content : [];
    if (typeof result === 'string') own.add(result);
    for (const part of parts) if (typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string') own.add((part as { text: string }).text);
    const walk = (value: unknown, depth: number, hops: number, decorated: boolean): void => {
        if (value === null || value === undefined || depth > MAX_DEPTH) return;
        if (typeof value === 'string') {
            const link = decorated ? null : wholeMediaUrl(value) ?? (hops === 0 && own.has(value) ? sentenceMediaUrl(value) : null);
            if (link) {
                if (!seen.has(link)) {
                    seen.add(link);
                    found.push(link);
                }
                return;
            }
            const text = value.trim();
            if (hops < MAX_JSON_HOPS && (text.startsWith('{') || text.startsWith('[')) && text.length <= MAX_JSON_CHARS) {
                try {
                    walk(JSON.parse(text), 0, hops + 1, decorated);
                } catch {
                    // not JSON: text the tool read, which holds no file of its own
                }
            }
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) walk(item, depth + 1, hops, decorated);
            return;
        }
        if (typeof value === 'object') {
            for (const [key, item] of Object.entries(value as Record<string, unknown>)) walk(item, depth + 1, hops, decorated || DECORATION.test(key));
        }
    };
    walk(result, 0, 0, false);
    return found;
}

/** Words of an App action's name that say it looks or reads (whatever it makes is somebody else's data) and that win over any making word. */
const READS = new Set(['GET', 'LIST', 'SEARCH', 'FETCH', 'READ', 'FIND', 'QUERY', 'DOWNLOAD', 'RETRIEVE', 'LOOKUP']);
/** Words that say an App action makes the file itself (an image, a song, a document), alone or after CREATE. */
const MAKES = new Set(['GENERATE', 'GENERATES', 'GENERATION', 'SYNTHESIZE', 'SYNTHESIZES', 'RENDER', 'IMAGINE', 'DRAW', 'TTS']);
const MAKES_AFTER_CREATE = new Set(['IMAGE', 'IMAGES', 'SONG', 'MUSIC', 'AUDIO', 'VIDEO', 'SPEECH', 'PICTURE', 'CHART', 'DIAGRAM', 'DOCUMENT', 'PDF']);

/** Whether an App action (its slug, "OPENAI_CREATE_IMAGE", "ELEVENLABS_TEXT_TO_SPEECH_GENERATE") makes a file: the words of its name say so, and none says it reads. */
export function appActionMakesFiles(slug: string): boolean {
    const words = slug.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    if (words.some((word) => READS.has(word))) return false;
    if (words.some((word) => MAKES.has(word))) return true;
    return words.includes('CREATE') && words.some((word) => MAKES_AFTER_CREATE.has(word));
}

/**
 * The files an App's answer hands over: only those of an action that makes files (a batch's `results: [{ tool_slug, response }]`), and only a link that is the
 * whole value of a field or the one link of a sentence in its own response. Everything else an App answered (pages, mail, chat, listings, a link someone else
 * wrote such as a download_url) is data the Brick read, never attached.
 */
export function appFileLinksOf(result: unknown): string[] {
    const found: string[] = [];
    const walk = (value: unknown, depth: number, hops: number): void => {
        if (value === null || value === undefined || depth > MAX_DEPTH + 2) return;
        if (typeof value === 'string') {
            const text = value.trim();
            if (hops < MAX_JSON_HOPS && (text.startsWith('{') || text.startsWith('[')) && text.length <= MAX_JSON_CHARS) {
                try {
                    walk(JSON.parse(text), 0, hops + 1);
                } catch {
                    // not JSON
                }
            }
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) walk(item, depth + 1, hops);
            return;
        }
        if (typeof value === 'object') {
            const record = value as Record<string, unknown>;
            if (typeof record.tool_slug === 'string' && 'response' in record) {
                if (appActionMakesFiles(record.tool_slug)) for (const link of fileLinksOf(record.response)) if (!found.includes(link)) found.push(link);
                return;
            }
            for (const item of Object.values(record)) walk(item, depth + 1, hops);
        }
    };
    walk(result, 0, 0);
    return found;
}
