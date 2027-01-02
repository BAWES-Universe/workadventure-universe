/**
 * An HTML file sent in chat (a page a Brick's computer made, or one a person sends) runs in the window, in the same
 * locked box as a Brick's mini apps: its scripts run, but the page has no origin of its own, so it cannot reach the
 * game, the sign-in or anything kept in the browser, and it cannot fetch from other sites (common code libraries only).
 * Like a mini app, it can still open a WebRTC connection, which no page policy in today's browsers stops: whoever made
 * the file can learn the viewer's internet address that way.
 */
import { extensionOf } from "./fileKinds";

/** A page this big is not drawn at all: the viewer's own limit for any file. */
export const MAX_PAGE_BYTES = 100 * 1024 * 1024;

/**
 * A page up to this size runs by itself in the chat; a bigger one says its size and waits for a tap. It is the total
 * size Google's Lighthouse calls an enormous page (5,000 KiB, "Avoid enormous network payloads").
 */
export const PAGE_AUTO_BYTES = 5000 * 1024;

/** The same as a mini app's frame: never `allow-same-origin`, which would give the page the game's own origin. */
export const PAGE_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/**
 * A mini app's policy, plus `data:` and `blob:` in `connect-src` so a page can read a song or picture it carries in
 * itself (neither reaches the network). `frame-src` falls back to `default-src 'none'`, which also keeps the page from
 * being swapped for another site under the file's name.
 */
export const PAGE_POLICY = [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com data:",
    "img-src data: blob:",
    "media-src data: blob:",
    "connect-src data: blob:",
    "form-action 'none'",
    "base-uri 'none'",
].join("; ");

/** What a page's frame tells the game when the person does something in it. */
export const PAGE_USED = "universe-page-used";

/**
 * Runs inside the page, before its own scripts. The page has no address of its own, so a link would resolve against
 * the game's: a web link opens in a new tab, a jump within the page stays in the page, and any other goes nowhere.
 * A web link is marked on the way down, so a page that stops the click still opens it in a tab. The rest waits until
 * the page has had its say (`defaultPrevented`). A jump within the page replaces the history entry instead of adding
 * one, or the game's own Back would step the page instead of the chat.
 *
 * `scrollIntoView` scrolls only the page: the browser's own also scrolls the chat or window around it. A page that
 * sets out to do that can get the browser's own back from a frame it makes; the card's Stop button ends it.
 */
const LINK_SCRIPT = `(function () {
var WEB = /^(https?:|mailto:|tel:|\\/\\/)/i;
function linkOf(event) {
var link = event.target && event.target.closest ? event.target.closest("a") : null;
if (!link) return null;
var href = link.getAttribute("href");
if (href === null) href = link.getAttributeNS("http://www.w3.org/1999/xlink", "href");
return href === null ? null : { node: link, href: href.trim() };
}
addEventListener("click", function (event) {
var link = linkOf(event);
if (!link || !WEB.test(link.href)) return;
link.node.setAttribute("target", "_blank");
link.node.setAttribute("rel", "noopener noreferrer");
}, true);
addEventListener("click", function (event) {
var link = linkOf(event);
if (!link || event.defaultPrevented || WEB.test(link.href) || /^javascript:/i.test(link.href)) return;
event.preventDefault();
if (link.href.charAt(0) === "#") location.replace("about:srcdoc" + link.href);
});
var shift = function (align, from, to, low, high) {
if (align === "start") return from - low;
if (align === "end") return to - high;
if (align === "center") return (from + to - low - high) / 2;
if ((from >= low && to <= high) || (from <= low && to >= high)) return 0;
return (from < low) === (to - from < high - low) ? from - low : to - high;
};
var here = function (where) {
if (!this.getClientRects().length) return;
var options = typeof where === "object" && where ? where : { block: where === false ? "end" : "start" };
var block = options.block || "start", inline = options.inline || "nearest";
var root = document.documentElement, own = document.scrollingElement, style = getComputedStyle(this);
var el = this, nested = false;
var spot = function () {
var r = el.getBoundingClientRect(), m = function (side) { return parseFloat(style["scrollMargin" + side]) || 0; };
return { top: r.top - m("Top"), bottom: r.bottom + m("Bottom"), left: r.left - m("Left"), right: r.right + m("Right") };
};
for (var box = el.parentElement; box; box = box.parentElement) {
if (box === own || box === root || (box === document.body && getComputedStyle(root).overflow === "visible")) continue;
var at = spot(), edge = box.getBoundingClientRect(), top = edge.top + box.clientTop, left = edge.left + box.clientLeft;
var x = box.scrollLeft, y = box.scrollTop;
box.scrollTo({ behavior: "instant", top: y + shift(block, at.top, at.bottom, top, top + box.clientHeight), left: x + shift(inline, at.left, at.right, left, left + box.clientWidth) });
if (box.scrollTop !== y || box.scrollLeft !== x) nested = true;
}
var last = spot();
scrollTo({ behavior: nested ? "instant" : options.behavior || "auto", top: scrollY + shift(block, last.top, last.bottom, 0, root.clientHeight), left: scrollX + shift(inline, last.left, last.right, 0, root.clientWidth) });
};
Element.prototype.scrollIntoView = here;
if (Element.prototype.scrollIntoViewIfNeeded) Element.prototype.scrollIntoViewIfNeeded = here;
})();`;

/**
 * Runs inside the page, before its own scripts: says that the person did something in it, or that it plays sound or
 * video, so the chat does not close it without asking. A finger that scrolls past ends in `pointercancel`, which does
 * not count. A clock or an animation running by itself does not count either, or nearly every page would.
 */
const USED_SCRIPT = `(function () {
var up = parent, last = 0;
["pointerup", "keydown", "input", "change", "playing"].forEach(function (type) {
addEventListener(type, function (event) {
if (!event.isTrusted || Date.now() - last < 1000) return;
last = Date.now();
up.postMessage("${PAGE_USED}", "*");
}, true);
});
})();`;

/**
 * Runs in the wrapper around the page. A page that tries to leave is stopped by the wrapper's policy, which says so
 * here, and the browser then shows its own error in the frame: the page is drawn again. Only a stopped navigation
 * does this (a page that rewrites or reloads itself is left alone), and only a few times in a short while, so a page
 * that leaves as soon as it opens cannot loop.
 */
const RESTORE_SCRIPT = `(function () {
var frame = document.querySelector("iframe");
addEventListener("message", function (event) {
if (event.source === frame.contentWindow && event.data === "${PAGE_USED}") parent.postMessage(event.data, "*");
});
var page = frame.getAttribute("srcdoc");
var recent = [];
document.addEventListener("securitypolicyviolation", function (event) {
if (!/^(frame-src|child-src|default-src)/.test(event.effectiveDirective || event.violatedDirective)) return;
var now = Date.now();
recent = recent.filter(function (at) { return now - at < 10000; });
if (recent.length >= 3) return;
recent.push(now);
setTimeout(function () { frame.srcdoc = page; }, 100);
});
})();`;

export function isPageFile(name: string | undefined): boolean {
    const extension = extensionOf(name);
    return extension === "html" || extension === "htm";
}

/** The name a page gives itself, read without running it or loading anything it names. */
export function titleOfPage(html: string): string | undefined {
    // Template contents have an inert owner document. Never insert the attachment into the live document.
    const template = document.createElement("template");
    template.innerHTML = html;
    const title = template.content.querySelector("title")?.textContent?.replace(/\s+/g, " ").trim();
    return title ? title.slice(0, 120) : undefined;
}

function asAttribute(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * The `srcdoc` of the window's frame for a page: a wrapper that holds the page in a frame of its own. The wrapper's
 * policy is what stops that inner frame from loading another site; a single frame could not be held to it.
 */
export function pageFrameDocument(html: string): string {
    const policy = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;
    // The policy and the link rule come first, so nothing the file holds can get ahead of them.
    const page = `<!doctype html><meta charset="utf-8">${policy}<script>${USED_SCRIPT}${LINK_SCRIPT}</script>${html}`;
    return (
        `<!doctype html><meta charset="utf-8">${policy}` +
        `<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%;background:#fff}</style>` +
        `<iframe sandbox="${PAGE_SANDBOX}" referrerpolicy="no-referrer" srcdoc="${asAttribute(page)}"></iframe>` +
        `<script>${RESTORE_SCRIPT}</script>`
    );
}
