/**
 * Finds the links in a chat message, the way people actually type them: full URLs (https://bawes.net/about) and
 * bare site names (bawes.net, www.example.com/pricing). Bare names get https://.
 *
 * Bare names only count with a known web suffix, so file names and code (index.ts, node.js, readme.md) and e-mail
 * addresses are never taken for links. Same rules as the bots' link reading (bots/utils/chatLinks.ts).
 */

import {
    BARE_DOMAIN,
    findLinks,
    quietLinks,
    TRAILING_PUNCTUATION,
} from "@workadventure/shared-utils/src/ChatLinks/findLinks";

// A link sent as <link>. The composer and a card's words both write it this way
const BRACKETED = /<(https?:\/\/[^\s<>]*)>/gi;
// Brackets a person typed, as the composer sends them
const TYPED = /&lt;(https?:\/\/(?:(?!&lt;|&gt;)[^\s<>])*)&gt;/gi;
const BRACKETED_OR_TYPED = new RegExp(`${BRACKETED.source}|${TYPED.source}`, "gi");
const CODE_PARTS = /(```[\s\S]*?```|`[^`\n]*`)/;

/**
 * The words with each <link> as the link alone, for a place that shows them without reading Markdown: a list row, a
 * notification, Copy text. An HTML parser would take the <…> for a tag and drop the link, so words that are about to be
 * parsed (`forHtml`) also keep a link's "&" as it is, and keep the brackets of one written inside code.
 */
export function unwrapLinks(text: string, forHtml = false): string {
    return text
        .split(CODE_PARTS)
        .map((part, index) => {
            const inCode = index % 2 === 1;
            if (inCode && !forHtml) return part;
            return part.replace(BRACKETED, (whole, url: string) => {
                if (!forHtml) return url;
                const safe = url.replace(/&(?!amp;)/g, "&amp;");
                return inCode ? `&lt;${safe}&gt;` : safe;
            });
        })
        .join("");
}

/** The words as the edit box, which reads HTML, must be given them: each <link> as the characters it is. */
export function linksForEditing(body: string): string {
    return body.replace(BRACKETED, (_, url: string) => `&lt;${url.replace(/&(?!amp;)/g, "&amp;")}&gt;`);
}

/** The edit box's words as they are sent: each <link> goes back as it was written before the box was opened. */
export function linksAfterEditing(edited: string, original: string): string {
    // The box gives every & back as &amp;, so the two are matched without it
    const key = (url: string) => url.replace(/&amp;/g, "&");
    // The box shows a <link> and brackets the person typed alike, so each goes back in the order they stood
    const had = new Map<string, string[]>();
    for (const [written, bracketed, typed] of original.matchAll(BRACKETED_OR_TYPED)) {
        const url = key(bracketed ?? typed);
        had.set(url, [...(had.get(url) ?? []), written]);
    }
    return edited.replace(TYPED, (whole, url: string) => had.get(key(url))?.shift() ?? whole);
}

// The composer keeps & as &amp;: the same link either way.
function sameLink(a: string, b: string): boolean {
    return a.replace(/&amp;/g, "&") === b.replace(/&amp;/g, "&");
}

/** Every link in the text that can get a preview, in order, without duplicates, at most `max`. */
export function extractChatLinks(text: string, max: number): string[] {
    const urls = findLinks(text)
        .filter((link) => !link.noPreview)
        .map(({ url }) => url);
    return urls.filter((url, index) => urls.indexOf(url) === index).slice(0, max);
}

/** Every link in the text, those sent without a preview too, in order and without duplicates (a chat's shared links). */
export function chatLinksIn(text: string | undefined): string[] {
    const urls = findLinks(text).map(({ url }) => url.replace(/&amp;/g, "&"));
    return urls.filter((url, index) => urls.indexOf(url) === index);
}

/**
 * The text to send when the sender closed a link's preview in the message box: the link goes as <link>, the way
 * Discord marks a link without a preview. It stays a link (Markdown shows <https://…> as one) and bots still read it.
 * A bare name gets https:// so Markdown sees a link rather than a tag.
 */
export function withoutPreview(text: string, urls: string[]): string {
    return quietLinks(text, (link) => urls.some((url) => sameLink(url, link.url)));
}

/**
 * The text without its last link when that link ends the message (only spaces or end punctuation after it) and is
 * `url`: its card shows it instead, like the approved mock. Undefined when the link doesn't end the message.
 */
export function withoutTrailingLink(text: string, url: string): string | undefined {
    const links = findLinks(text);
    const last = links[links.length - 1];
    if (!last || last.noPreview || !sameLink(last.url, url)) return undefined;
    const after = text.slice(last.index + last.raw.length);
    if (!/^(?:[\s.,!?;:]|&nbsp;)*$/.test(after)) return undefined;
    return text.slice(0, last.index).trimEnd();
}

// Inside these, a site name stays as typed.
const NO_LINKS_INSIDE = "a, code, pre";

/**
 * Turns the bare site names in rendered message HTML (bawes.net, example.com/pricing) into links, as other chat
 * apps do. Full URLs are already links (Markdown autolinks them); links and code are left alone.
 */
export function linkifyBareDomains(html: string): string {
    // matchAll() starts from the regex's lastIndex: a quick test() must leave it at 0.
    const hasSiteName = BARE_DOMAIN.test(html);
    BARE_DOMAIN.lastIndex = 0;
    if (!hasSiteName) return html;

    const template = document.createElement("template");
    template.innerHTML = html;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.parentElement?.closest(NO_LINKS_INSIDE)) textNodes.push(node as Text);
    }

    for (const textNode of textNodes) {
        const text = textNode.data;
        const fragment = document.createDocumentFragment();
        let last = 0;
        for (const match of text.matchAll(BARE_DOMAIN)) {
            const site = match[1].replace(TRAILING_PUNCTUATION, "");
            const index = match.index ?? 0;
            fragment.append(text.slice(last, index));
            const link = document.createElement("a");
            link.href = `https://${site}`;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = site;
            fragment.append(link);
            last = index + site.length;
        }
        if (last === 0) continue;
        fragment.append(text.slice(last));
        textNode.replaceWith(fragment);
    }
    return template.innerHTML;
}
