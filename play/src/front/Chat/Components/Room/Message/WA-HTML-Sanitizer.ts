import DOMPurify from "dompurify";

// The shared cleaner keeps this hook: other parts of the game clean their own HTML with it too, and links there open in a new tab as well.
DOMPurify.addHook("afterSanitizeAttributes", function (node) {
    if ("target" in node) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
    }
});

/**
 * What a chat message may contain: what its Markdown makes (paragraphs, emphasis, lists, quotes, headings, links, pictures, tables, code
 * and the spans a code block's colours need) and nothing else. A message is only ever words and these elements: it never brings its own styling,
 * a form, a frame or a drawing.
 */
const CHAT_TAGS = [
    "p",
    "br",
    "hr",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "del",
    "s",
    "ins",
    "mark",
    "sub",
    "sup",
    "kbd",
    "code",
    "pre",
    "span",
    "blockquote",
    "ul",
    "ol",
    "li",
    "a",
    "img",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
];

/** Never allowed, whatever else changes: elements that style the page, load another one, take input or draw. */
const CHAT_FORBIDDEN_TAGS = [
    "style",
    "link",
    "meta",
    "base",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "svg",
    "math",
    "template",
    "script",
    "noscript",
    "audio",
    "video",
    "source",
    "track",
    "canvas",
    "dialog",
    "details",
    "summary",
];

/** What a link, a picture, a table cell or a list may carry. `class` is cut down below, `target` and `rel` are set below. */
const CHAT_ATTRIBUTES = [
    "href",
    "src",
    "alt",
    "title",
    "class",
    "target",
    "rel",
    "align",
    "colspan",
    "rowspan",
    "start",
];

/**
 * The classes a message may keep, and only on the elements that need them: a code block's own (`hljs`, `language-js`) and the colours the
 * highlighter puts on its words (`hljs-keyword`, `hljs-title function_`). Any other class would be one of the game's own (a layout class
 * can cover the whole screen), so it is dropped.
 */
const CODE_CLASS = /^(?:hljs(?:-[a-z0-9_]+)?|language-[a-z0-9_+#.-]+|[a-z]+_{1,2})$/i;
const CODE_ELEMENTS = new Set(["CODE", "PRE", "SPAN"]);

// Its own cleaner, so these rules never touch the other parts of the game that clean HTML.
const chatPurify = DOMPurify(window);

chatPurify.addHook("afterSanitizeAttributes", function (node) {
    if ("target" in node) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
    }
    const classes = node.getAttribute?.("class");
    if (classes === null || classes === undefined) return;
    const kept = CODE_ELEMENTS.has(node.nodeName) ? classes.split(/\s+/).filter((name) => CODE_CLASS.test(name)) : [];
    if (kept.length > 0) node.setAttribute("class", kept.join(" "));
    else node.removeAttribute("class");
});

export const sanitizeHTML = (html: string | Node): string => {
    return chatPurify.sanitize(html, {
        ALLOWED_TAGS: CHAT_TAGS,
        ALLOWED_ATTR: CHAT_ATTRIBUTES,
        FORBID_TAGS: CHAT_FORBIDDEN_TAGS,
        FORBID_ATTR: ["style", "id", "name"],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
    });
};
