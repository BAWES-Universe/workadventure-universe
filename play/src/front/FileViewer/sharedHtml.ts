/**
 * The current chat upload size (MessageInputBar.svelte, UPLOAD_MAX_FILESIZE) is the initial
 * page budget. This is a separate setting from upload, source-code preview and artifacts.
 */
export const MAX_HTML_PAGE_BYTES = 10 * 1024 * 1024;

/**
 * A dedicated message boundary and Svelte action. Run a shared page only on request. The fixed outer document has a
 * neutral address: a srcdoc directly under the game inherits even its private URL in
 * document.baseURI. Neither the file nor the game address goes into this frame URL.
 *
 * The inner srcdoc inherits the shell's policy. In particular frame-src prevents even
 * a link or a redirect from navigating the inner frame to another site. This is Orbit's
 * artifact pagePolicy narrowed to inline code and local media. A private file has no
 * published media folder, external libraries, forms or popup privileges.
 */
export function createSharedPageHost() {
    const policy = [
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "font-src data:",
        "img-src data: blob:",
        "media-src data: blob:",
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-src 'none'",
        // Chromium: no WebRTC at all in the page or any frame it makes (it is not covered by connect-src)
        "webrtc 'block'",
    ].join("; ");
    // Everywhere else the page gets no way to make a peer connection: STUN/ICE would tell the sender the viewer's address and the
    // time they pressed Run. It runs first in the page, before anything the sender wrote. A frame the page makes for itself is
    // refused by frame-src (the e2e test tries one), so there is no second window with a fresh RTCPeerConnection. The browser's
    // DNS hints are switched off for the same reason.
    const guard = `<meta http-equiv="x-dns-prefetch-control" content="off"><script>(function () {
    var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"];
    function lock(win) {
        try {
            names.forEach(function (name) {
                Object.defineProperty(win, name, {
                    value: function () { throw new DOMException("Peer connections are not allowed in a shared page", "NotAllowedError"); },
                    writable: false,
                    configurable: false,
                });
            });
        } catch (error) {}
        return win;
    }
    lock(window);
})();</script>`;
    // The guard goes after a leading doctype, so the page's own rendering mode is not changed
    function guarded(source: string): string {
        const doctype = /^\s*<!doctype[^>]*>/i.exec(source);
        return doctype ? doctype[0] + guard + source.slice(doctype[0].length) : guard + source;
    }
    const shell = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:none}</style>
<iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
const channel = new MessageChannel();
channel.port1.onmessage = event => {
    channel.port1.close();
    document.querySelector("iframe").srcdoc = event.data;
};
parent.postMessage("shared-page-ready", "*", [channel.port2]);
</script>`;

    // Only the fixed outer document may receive the page, once, over its private port.
    // Keep the guard for the entire subtree until the frame is destroyed.
    const pages = new Map<HTMLIFrameElement, string | undefined>();
    function isolateSharedPages(event: MessageEvent) {
        if (!pages.size) return;
        let sender = event.source as Window | null;
        while (sender && sender !== window) {
            for (const [frame, source] of pages) {
                if (sender !== frame.contentWindow) continue;
                event.stopImmediatePropagation();
                if (
                    source !== undefined &&
                    event.source === sender &&
                    event.origin === "null" &&
                    event.data === "shared-page-ready" &&
                    event.ports.length === 1
                ) {
                    pages.set(frame, undefined);
                    event.ports[0].postMessage(guarded(source));
                    event.ports[0].close();
                }
                return;
            }
            if (sender.parent === sender) return;
            sender = sender.parent;
        }
    }

    function runSharedPage(frame: HTMLIFrameElement, source: string): { destroy(): void } {
        pages.set(frame, source);
        frame.setAttribute("sandbox", "allow-scripts");
        frame.setAttribute("referrerpolicy", "no-referrer");
        frame.src = "data:text/html;charset=utf-8," + encodeURIComponent(shell);
        return { destroy: () => pages.delete(frame) };
    }

    return { runSharedPage, isolateSharedPages };
}

export const { runSharedPage, isolateSharedPages } = createSharedPageHost();
