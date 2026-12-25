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

/** Fields that carry text somebody wrote (a body, a snippet, a message): in a maker's answer they are never read for a file. */
const TEXT_FIELDS = /^(body|text|snippet|message|comment|content|description|summary|notes?)$/i;

/** In a maker's answer, a link is a file it made only under a key that names a file; a key that names something echoed (a quote, an original, a thread, an attachment) never. */
const FILE_KEY = /^(url|[a-z0-9]+_url|[a-z0-9]+Url|images?|audio|video|files?|outputs?)$/i;
const ECHOED = /(quoted|original|thread|forward|previous|attachment|source|reference|citation|related|input|request|reply|replies|parent|sender|author)|(^|_)from(_|$)/i;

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
export function fileLinksOf(result: unknown, options: { fieldsOnly?: boolean; sentences?: boolean } = {}): string[] {
    const found: string[] = [];
    const seen = new Set<string>();
    // The tool's own words (the answer as text, or the text parts of an MCP answer) are the only place a sentence may name a file: a line inside what the tool READ
    // (a comment, an email, a search hit, a chat line, a page) was written by someone else and is never one
    const own = new Set<string>();
    const parts = Array.isArray(result) ? result : typeof result === 'object' && result !== null && Array.isArray((result as { content?: unknown }).content) ? (result as { content: unknown[] }).content : [];
    if (typeof result === 'string') own.add(result);
    for (const part of parts) if (typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string') own.add((part as { text: string }).text);
    const walk = (value: unknown, depth: number, hops: number, decorated: boolean, key = ''): void => {
        if (value === null || value === undefined || depth > MAX_DEPTH) return;
        if (typeof value === 'string') {
            const link = decorated || (options.fieldsOnly && !FILE_KEY.test(key)) ? null : wholeMediaUrl(value) ?? (options.sentences && !options.fieldsOnly && hops === 0 && own.has(value) ? sentenceMediaUrl(value) : null);
            if (link) {
                if (!seen.has(link)) {
                    seen.add(link);
                    found.push(link);
                }
                return;
            }
            const text = value.trim();
            if (!options.fieldsOnly && hops < MAX_JSON_HOPS && (text.startsWith('{') || text.startsWith('[')) && text.length <= MAX_JSON_CHARS) {
                try {
                    walk(JSON.parse(text), 0, hops + 1, decorated);
                } catch {
                    // not JSON: text the tool read, which holds no file of its own
                }
            }
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) walk(item, depth + 1, hops, decorated, key);
            return;
        }
        if (typeof value === 'object') {
            for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
                if (options.fieldsOnly && TEXT_FIELDS.test(name)) continue;
                walk(item, depth + 1, hops, decorated || DECORATION.test(name) || (!!options.fieldsOnly && ECHOED.test(name)), name);
            }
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
 * The files an App's answer hands over: only the batch tool's own result records (`data.results[i] = { tool_slug, response }`, at the top of the answer, never
 * inside JSON found in a field), only those of an action that makes files, and only a link that is the whole value of a field of its response (a body, a snippet or
 * a message is text somebody wrote, even when a maker echoes it). Everything else an App answered (pages, mail, chat, listings, a link someone else wrote such as
 * a download_url, any other tool of the App link) is data the Brick read, never attached.
 */
export function appFileLinksOf(result: unknown): string[] {
    const found: string[] = [];
    for (const { slug, response } of batchRecords(result)) {
        if (!appActionMakesFiles(slug)) continue;
        for (const link of fileLinksOf(response, { fieldsOnly: true })) if (!found.includes(link)) found.push(link);
    }
    return found;
}

/** What each action of a batch call answered, whichever way the answer is wrapped. Empty for anything that is not a batch answer. */
export function batchRecords(result: unknown): Array<{ slug: string; response: unknown }> {
    const records: Array<{ slug: string; response: unknown }> = [];
    // The answers to read: the batch's own answer, or each answer a batch that was split (some actions off or waiting for an OK) wrapped under `done`, at the top only
    const answers: unknown[] = [];
    // `done` is followed once (the composed wrapper is ours, at the top); lists inside it (an answer that is an MCP content array, a list of such answers) are walked 3 deep
    const gather = (value: unknown, lists: number, wrapped: boolean): void => {
        if (lists > 3 || value === null || value === undefined) return;
        if (Array.isArray(value)) {
            for (const item of value) gather(item, lists + 1, wrapped);
            return;
        }
        if (typeof value === 'object' && 'done' in (value as object) && !('data' in (value as object)) && !('results' in (value as object)) && !('type' in (value as object))) {
            if (!wrapped) gather((value as { done: unknown }).done, lists, true);
            return;
        }
        answers.push(value);
    };
    gather(result, 0, false);
    if (typeof result === 'object' && result !== null && !Array.isArray(result) && Array.isArray((result as { content?: unknown }).content)) gather((result as { content: unknown[] }).content, 1, true);
    for (const part of answers) {
        let answer: unknown = typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text' ? (part as { text?: unknown }).text : part;
        if (typeof answer === 'string') {
            try {
                answer = JSON.parse(answer);
            } catch {
                continue;
            }
        }
        if (typeof answer !== 'object' || answer === null) continue;
        const top = answer as { data?: { results?: unknown }; results?: unknown };
        const results = Array.isArray(top.data?.results) ? top.data.results : Array.isArray(top.results) ? top.results : [];
        for (const record of results) {
            if (typeof record !== 'object' || record === null) continue;
            const { tool_slug: slug, response } = record as { tool_slug?: unknown; response?: unknown };
            if (typeof slug === 'string') records.push({ slug, response });
        }
    }
    return records;
}
