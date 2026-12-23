/**
 * An HTML file sent in chat (a page a Brick's computer made, or one a person sends) runs in the window, in the same
 * locked box as a Brick's mini apps: its scripts run, but the page has no origin of its own, so it cannot reach the
 * game, the sign-in or anything kept in the browser, and it cannot call other sites (common code libraries only).
 */
import { extensionOf } from "./fileKinds";

/** A bigger page is shown as its code, with the download: it is Claude's limit for one published page. */
export const MAX_PAGE_BYTES = 16 * 1024 * 1024;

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

/**
 * Runs inside the page, before its own scripts. The page has no address of its own, so a link would resolve against
 * the game's: a jump within the page stays in the page, a web link opens in a new tab, and any other goes nowhere.
 */
const LINK_SCRIPT = `addEventListener("click", function (event) {
var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
if (!link || event.defaultPrevented) return;
var href = link.getAttribute("href").trim();
if (/^javascript:/i.test(href)) return;
if (/^(https?:|mailto:|tel:|\\/\\/)/i.test(href)) {
link.setAttribute("target", "_blank");
link.setAttribute("rel", "noopener noreferrer");
return;
}
event.preventDefault();
if (href.charAt(0) === "#") location.hash = href;
});`;

/**
 * Runs in the wrapper around the page. A page that tried to leave (the policy stops it, and the browser then shows its
 * own error in the frame) is drawn again; a few times only, so one that leaves as soon as it opens cannot loop.
 */
const RESTORE_SCRIPT = `(function () {
var frame = document.querySelector("iframe");
var page = frame.getAttribute("srcdoc");
var opening = true;
var restored = 0;
frame.addEventListener("load", function () {
if (opening) { opening = false; return; }
if (restored >= 3) return;
restored += 1;
opening = true;
frame.srcdoc = page;
});
})();`;

export function isPageFile(name: string | undefined): boolean {
    const extension = extensionOf(name);
    return extension === "html" || extension === "htm";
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
    const page = `<!doctype html><meta charset="utf-8">${policy}<script>${LINK_SCRIPT}</script>${html}`;
    return (
        `<!doctype html><meta charset="utf-8">${policy}` +
        `<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%;background:#fff}</style>` +
        `<iframe sandbox="${PAGE_SANDBOX}" referrerpolicy="no-referrer" srcdoc="${asAttribute(page)}"></iframe>` +
        `<script>${RESTORE_SCRIPT}</script>`
    );
}
