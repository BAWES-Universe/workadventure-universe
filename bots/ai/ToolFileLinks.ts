/**
 * Which links in a tool's answer are a file the tool handed over (a song, a picture it made), as against a link that is only part of what it read.
 *
 * A tool's answer is for the Brick to read. Only a file the tool handed over is attached to the reply (direct message) or sent into the chat (bubble):
 * a link that is the whole value of a field (`{ audio_url: "https://…/song.mp3" }`, one entry of a list of files). A link inside text the tool read (a
 * pull request's description, an email, a page's markup, a comment's badges and buttons) is never sent: it was not made for the person, and one pull
 * request page alone carries dozens of them. A field that is only decoration (an avatar, an icon, a logo, a badge, a thumbnail) is never a file either,
 * whatever it holds. This is how the standard tool protocols draw it: what a tool returns for people to see is a typed file or image part, and text is for the model.
 */

const MEDIA_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mp3', 'wav', 'ogg']);
/** A field named for a decoration, or inside one (an avatar, a profile): what it holds is never a file the tool made. */
const DECORATION = /(avatar|icon|logo|badge|thumb|favicon|emoji|gravatar|profile)/i;
/** How deep an answer is read, and how many JSON texts inside one another (an MCP text part that holds JSON). */
const MAX_DEPTH = 6;
const MAX_JSON_HOPS = 2;
/** A text longer than this is not read as JSON: a file's answer is small, a page is not. */
const MAX_JSON_CHARS = 2_000_000;

/** The media link a whole value is, or null when it is anything else (text that has a link inside it is not one). */
function wholeMediaUrl(value: string): string | null {
    const text = value.trim();
    if (!/^https?:\/\/\S+$/i.test(text)) return null;
    try {
        const ext = new URL(text).pathname.match(/\.(\w+)$/)?.[1]?.toLowerCase();
        return ext && MEDIA_EXTENSIONS.has(ext) ? text : null;
    } catch {
        return null;
    }
}

/** The links of the files a tool's answer hands over, once each, in the order they are met. Handles a link, a field, a list and an MCP answer's JSON text. */
export function fileLinksOf(result: unknown): string[] {
    const found: string[] = [];
    const seen = new Set<string>();
    const walk = (value: unknown, depth: number, hops: number, decorated: boolean): void => {
        if (value === null || value === undefined || depth > MAX_DEPTH) return;
        if (typeof value === 'string') {
            const link = decorated ? null : wholeMediaUrl(value);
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
                    walk(JSON.parse(text), depth + 1, hops + 1, decorated);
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
