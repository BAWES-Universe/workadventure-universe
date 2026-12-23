/**
 * The page an artifact's frame is held in. The game's own page may hold any site (maps embed all kinds), so an artifact
 * is not framed by it directly: it sits one level down, in a small page of the game's whose policy lets its one frame hold
 * the artifact's address and nothing else, as Orbit's shared page does. The holder also passes messages between the page
 * and the window, so the page still talks to its parent and hears its parent.
 */

/** Sent by the holder when its frame loads again after the first time (a page that reloads itself). */
export const ARTIFACT_RELOADED = "universe-artifact-reloaded";

/** The same lock on the holder and on the page in it. */
export const ARTIFACT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

const RELAY = `
var loads = 0;
function held() { return document.getElementById("page"); }
addEventListener("message", function (event) {
    var page = held();
    if (!page) return;
    if (event.source === page.contentWindow) parent.postMessage(event.data, "*");
    else if (event.source === parent) page.contentWindow.postMessage(event.data, "*");
});
function loaded() {
    if (loads++) parent.postMessage("${ARTIFACT_RELOADED}", "*");
}
`;

function attribute(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The one address, written as a policy source. `;` and `,` would end it, so they are written as codes. */
function sourceOf(address: string): string {
    try {
        const url = new URL(address);
        if (url.protocol !== "https:" && url.protocol !== "http:") return "'none'";
        return url.origin + url.pathname.replace(/;/g, "%3B").replace(/,/g, "%2C");
    } catch {
        return "'none'";
    }
}

export function artifactHolderDocument(address: string, title: string): string {
    return (
        `<!doctype html><html><head><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="${attribute(`frame-src ${sourceOf(address)}`)}">` +
        `<style>:root{color-scheme:normal}html,body{margin:0;height:100%;overflow:hidden;background:#0a0814}` +
        `iframe{display:block;width:100%;height:100%;border:0}</style>` +
        `<script>${RELAY}</script></head><body>` +
        `<iframe id="page" title="${attribute(title)}" src="${attribute(address)}" sandbox="${ARTIFACT_SANDBOX}" ` +
        `referrerpolicy="no-referrer" allow="" onload="loaded()"></iframe>` +
        `</body></html>`
    );
}
