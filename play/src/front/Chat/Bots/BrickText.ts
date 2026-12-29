import createDOMPurify from "dompurify";

/**
 * What a Brick's direct-message text may do in the page (reply cards, F9): nothing in it asks any outside site for anything
 * on its own. A picture a Brick writes (a markdown `![alt](https://…)` or an `<img>`) becomes a plain link the person can tap
 * to open; the picture itself is never requested. Messages of people, galleries and nearby chat are not touched.
 *
 * This is the game's side of the rule. The Brick's side (the bot server) never gives a card a web address for a picture.
 */

/** Tags that load something by themselves (a picture, a frame, media, a style sheet) or carry a form. None survive in a Brick's text. */
const FORBID_TAGS = [
    "img",
    "picture",
    "source",
    "video",
    "audio",
    "track",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "svg",
    "math",
    "image",
    "use",
    "link",
    "style",
    "meta",
    "base",
    "form",
    "input",
    "button",
    "select",
    "textarea",
];

/** Attributes that name an address to load, or a style that can. */
const FORBID_ATTR = [
    "srcset",
    "src",
    "background",
    "poster",
    "ping",
    "data",
    "action",
    "formaction",
    "xlink:href",
    "dynsrc",
    "lowsrc",
    // Words the person cannot see but copy and read-aloud would take
    "hidden",
];

/** The one inline style the chat itself writes on a link. Any other style could name a picture to load (`background: url(...)`). */
const OWN_LINK_STYLE = /^\s*color:\s*white;?\s*$/i;

type Purifier = ReturnType<typeof createDOMPurify>;
let purifier: Purifier | undefined;

function brickPurifier(): Purifier {
    if (purifier) return purifier;
    const instance = createDOMPurify(window);
    instance.addHook("afterSanitizeAttributes", (node) => {
        if ("target" in node) {
            node.setAttribute("target", "_blank");
            node.setAttribute("rel", "noopener noreferrer");
        }
    });
    instance.addHook("uponSanitizeAttribute", (_node, data) => {
        if (data.attrName === "style" && !OWN_LINK_STYLE.test(data.attrValue)) data.keepAttr = false;
    });
    purifier = instance;
    return instance;
}

/**
 * Character references (`&amp;`, `&#38;`) in an address as markdown gives it: marked leaves them for the browser to read, and an address
 * is read here before the browser sees it. They are read the way a browser reads them in an attribute (`&amp;h=200` is `&h=200`, while
 * `&not=200` stays as written: an old name without its `;` is not read when `=` or a letter follows it), in a page that is never drawn and loads
 * nothing (DOMParser), so nothing in the address is run or requested.
 */
function withoutReferences(value: string): string {
    if (!value.includes("&")) return value;
    const page = new DOMParser().parseFromString(`<a href="${value.replace(/"/g, "&quot;")}">`, "text/html");
    return page.querySelector("a")?.getAttribute("href") ?? value;
}

/** An address a person may be sent to by a tap: a web page, never a script or a data address. */
function webAddress(value: string | null | undefined): URL | undefined {
    if (!value) return undefined;
    try {
        const url = new URL(value.trim());
        return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
    } catch {
        return undefined;
    }
}

const escapeHtml = (value: string): string =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The words a picture's link shows: its description, or else the site it is on. */
function linkWords(description: string | null | undefined, url: URL): string {
    const words = (description ?? "").trim();
    return words !== "" ? words : url.hostname.replace(/^www\./, "");
}

/**
 * The markdown renderer's answer for `![description](address)` in a Brick's text: a link with the description (or the site),
 * so nothing is requested until the person taps it. `description` arrives already escaped, as marked gives it.
 */
export function brickImageLink(href: string | null, _title: string | null, description: string): string {
    // The address is read as written by the person, so `?w=100&amp;h=200` is two parameters; it is escaped again for the attribute below
    const url = webAddress(href === null ? null : withoutReferences(href));
    if (!url) return description;
    const words = description.trim() !== "" ? description : escapeHtml(linkWords("", url));
    return `<a href="${escapeHtml(
        url.href
    )}" target="_blank" rel="noopener noreferrer" style="color: white;">${words}</a>`;
}

/** Replaces every `<img>` of some HTML with a link to its address (or its description, inside a link already), in an inert template that loads nothing. */
function picturesToLinks(html: string): string {
    if (!/<img\b/i.test(html)) return html;
    const template = document.createElement("template");
    template.innerHTML = html;
    for (const picture of Array.from(template.content.querySelectorAll("img"))) {
        const url = webAddress(picture.getAttribute("src"));
        const description = picture.getAttribute("alt");
        if (!url || picture.closest("a")) {
            // Inside a link already (a link cannot hold a link), or without a web address: its words, else the site's name when there is
            // an address (so the link around it has something to show), else nothing
            const words = (description ?? "").trim() || (url ? linkWords("", url) : "");
            picture.replaceWith(document.createTextNode(words));
            continue;
        }
        const link = document.createElement("a");
        link.setAttribute("href", url.href);
        link.setAttribute("style", "color: white;");
        link.textContent = linkWords(description, url);
        picture.replaceWith(link);
    }
    return template.innerHTML;
}

/** A Brick's message HTML made safe to show: pictures are links, and nothing that loads on its own is left. */
export function sanitizeBrickHTML(html: string): string {
    return brickPurifier().sanitize(picturesToLinks(html), {
        FORBID_TAGS,
        FORBID_ATTR,
        USE_PROFILES: { html: true },
    });
}
