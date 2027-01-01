/**
 * The page an artifact's frame is held in. The game's own page may hold any site (maps embed all kinds), so an artifact
 * is not framed by it directly: it sits one level down, in a small page of the game's whose policy lets its one frame hold
 * the artifact's address and nothing else, as Orbit's shared page does. The holder also passes the page's payment and AI messages
 * between the page and the window, so the page still talks to its parent and hears its parent, and tells the window when the
 * page tried to go to another website.
 */

/** Sent by the holder when its frame loads again after the first time (a page that reloads itself). */
export const ARTIFACT_RELOADED = "universe-artifact-reloaded";

/** Sent by the holder when the page tried to go to another website and was stopped: `to` is what the browser names of it. */
export const ARTIFACT_LEFT = "universe-artifact-left";

/**
 * The other website a stopped page was going to: its name, and its front page. Null for an address that is no website, and
 * for the host the page itself (`own`) is served from, whose name would mean nothing to the reader.
 */
export function otherSite(to: string, own: string): { name: string; address: string } | null {
    try {
        const url = new URL(to);
        if (url.protocol !== "https:" && url.protocol !== "http:") return null;
        if (url.origin === new URL(own).origin) return null;
        return { name: url.host, address: `${url.origin}/` };
    } catch {
        return null;
    }
}

/** The lock on the artifact's own frame: its scripts run, and it has no origin of its own. */
export const ARTIFACT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/**
 * The lock on the holder, which alone also keeps the game's origin: a private page is sent so that only the game and
 * Orbit may frame it, and the browser asks that of every page above it. Never for the artifact's own frame.
 */
export const HOLDER_SANDBOX = `${ARTIFACT_SANDBOX} allow-same-origin`;

/** Sent by the page once it has loaded (Orbit adds that to the file it serves). The holder passes on the bare note. */
export const ARTIFACT_DRAWN = "universe-artifact-drawn";

/** Asked by the window, in case it was not listening when the page loaded. The holder passes on the bare question. */
export const ARTIFACT_DRAWN_ASKED = "universe-artifact-drawn?";

/** How long the holder waits before saying its frame loaded again. */
export const RELOAD_WAIT_MS = 200;

// Because the holder has the game's origin, what the page says must not reach the window as it is: only the payment
// messages (see PagePayments), the AI's (see PageAi), the note that the page is drawn and the question whether it is pass, rebuilt from their own fields, and only plain values.
const RELAY = `
var loads = 0;
var stopped = false;
addEventListener("securitypolicyviolation", function (event) {
    if (String(event.effectiveDirective || event.violatedDirective).indexOf("frame-src") !== 0) return;
    stopped = true;
    parent.postMessage({ universe: "${ARTIFACT_LEFT}", to: String(event.blockedURI) }, "*");
});
function held() { return document.getElementById("page"); }
function only(data, kind, fields) {
    if (!data || data.universe !== kind) return null;
    var out = { universe: kind };
    fields.forEach(function (field) {
        var value = data[field];
        if (typeof value === "string" || typeof value === "boolean") out[field] = value;
    });
    return out;
}
// What a person typed for a page's AI: the one value that is not plain, rebuilt only when each part of it is text or a number
function typed(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    var out = {};
    var plain = Object.keys(value).every(function (name) {
        out[name] = value[name];
        return typeof value[name] === "string" || typeof value[name] === "number";
    });
    return plain ? out : null;
}
addEventListener("message", function (event) {
    var page = held();
    if (!page) return;
    if (event.source === page.contentWindow) {
        var asked =
            only(event.data, "use-app", ["app", "request", "session", "restore"]) ||
            only(event.data, "use-ai", ["request", "session", "check"]) ||
            only(event.data, "${ARTIFACT_DRAWN}", []);
        var inputs = asked && asked.universe === "use-ai" && typed(event.data.inputs);
        if (inputs) asked.inputs = inputs;
        if (asked) parent.postMessage(asked, "*");
    } else if (event.source === parent) {
        var told =
            only(event.data, "app-result", ["status", "request", "session", "test"]) ||
            only(event.data, "ai-result", ["status", "request", "session", "text"]) ||
            only(event.data, "${ARTIFACT_DRAWN_ASKED}", []);
        if (told) page.contentWindow.postMessage(told, "*");
    }
});
function loaded() {
    // The window's frame carries the name of what is shown: taken from there, so a new name never draws the page again
    if (window.frameElement) held().title = window.frameElement.title;
    // The browser's own page for a stopped move loads too, and may do so before the stop is reported: wait for that, or
    // the window would draw the page anew and say nothing
    if (loads++) {
        setTimeout(function () {
            if (!stopped) parent.postMessage("${ARTIFACT_RELOADED}", "*");
        }, ${RELOAD_WAIT_MS});
    }
}
`;

function attribute(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * What a page may also be pointed at: mail, phone and message apps, which open beside it and leave it where it is, and
 * what the page made itself (`blob:`, which keeps the page's own lock).
 */
const BESIDE = "blob: mailto: tel: sms: whatsapp:";

/** The one address, written as a policy source. `;` and `,` would end it, so they are written as codes. */
function sourceOf(address: string): string {
    try {
        const url = new URL(address);
        if (url.protocol !== "https:" && url.protocol !== "http:") return "'none'";
        return `${url.origin}${url.pathname.replace(/;/g, "%3B").replace(/,/g, "%2C")} ${BESIDE}`;
    } catch {
        return "'none'";
    }
}

export function artifactHolderDocument(address: string): string {
    return (
        `<!doctype html><html><head><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="${attribute(`frame-src ${sourceOf(address)}`)}">` +
        `<style>:root{color-scheme:normal}html,body{margin:0;height:100%;overflow:hidden;background:#0a0814}` +
        `iframe{display:block;width:100%;height:100%;border:0}</style>` +
        `<script>${RELAY}</script></head><body>` +
        `<iframe id="page" src="${attribute(address)}" sandbox="${ARTIFACT_SANDBOX}" ` +
        `referrerpolicy="no-referrer" allow="" onload="loaded()"></iframe>` +
        `</body></html>`
    );
}
