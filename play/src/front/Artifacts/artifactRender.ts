import type { OpenedArtifact } from "./ArtifactApi";
import { reportArtifactRender } from "./ArtifactApi";
import { ARTIFACT_DRAWN, ARTIFACT_DRAWN_ASKED } from "./artifactHolder";

/**
 * What a page served as an artifact says once it has loaded. A frame fires load for an error page too, and the browser
 * hides the status of a file on another origin, so only the page itself can say it was drawn. It is given no token, and
 * one that can say so is running. A page without the line stays unknown.
 */
export { ARTIFACT_DRAWN };

function onScreen(element: HTMLElement): boolean {
    if (!element.isConnected || element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false)
        return false;
    const rect = element.getBoundingClientRect();
    return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < window.innerHeight &&
        rect.left < window.innerWidth
    );
}

/** One observation per opening, including a failed or hidden first draw. A later redraw cannot rescue it. */
export function observeArtifactRender(id: string, answer: OpenedArtifact, current: () => boolean) {
    const { renderToken, artifact, version, you } = answer;
    if (!renderToken || you.owner || artifact.id !== id || document.visibilityState !== "visible") return;
    let draws = 0;
    let asked = false;

    const observe = (element: HTMLElement | undefined, success: boolean) => {
        if (++draws !== 1 || !success || !element) return;
        const visible = () => draws === 1 && current() && document.visibilityState === "visible" && onScreen(element);
        if (!visible()) return;
        // Background tabs can pause frame callbacks until they become visible again.
        const cancel = () => {
            draws++;
        };
        document.addEventListener("visibilitychange", cancel, { once: true });
        // Leave a paint between the checks. A close, version change or switch to Code cancels the observation.
        requestAnimationFrame(() => {
            if (!visible()) {
                document.removeEventListener("visibilitychange", cancel);
                return;
            }
            requestAnimationFrame(() => {
                document.removeEventListener("visibilitychange", cancel);
                if (visible()) void reportArtifactRender(id, renderToken);
            });
        });
    };

    return {
        /**
         * A fast App can speak before the holder is bound. Give its unsolicited message a paint
         * to arrive first: asking at once could make two replies cancel a single real draw.
         * Load alone (including the browser's error page) still never spends a receipt.
         */
        ask(frame: HTMLIFrameElement | null | undefined) {
            if (
                asked ||
                draws ||
                !frame ||
                !frame.contentWindow ||
                !current() ||
                document.visibilityState !== "visible"
            )
                return;
            asked = true;
            const holder = frame.contentWindow;
            requestAnimationFrame(() => {
                if (
                    draws ||
                    !current() ||
                    document.visibilityState !== "visible" ||
                    !onScreen(frame) ||
                    holder !== frame.contentWindow
                )
                    return;
                // Same-origin srcdoc holder. Only the public question crosses the frame boundary.
                holder.postMessage({ universe: ARTIFACT_DRAWN_ASKED }, window.location.origin);
            });
        },
        /** A picture, which says it was drawn by having decoded. */
        loaded(event: Event) {
            const element = event.currentTarget;
            if (!(element instanceof HTMLImageElement)) return;
            observe(
                element,
                event.isTrusted && element.src === version.url && element.complete && element.naturalWidth > 0
            );
        },
        /** A message the window heard: only the one from its own frame counts, whether that is the page or its holder. */
        said(event: MessageEvent, frame: HTMLIFrameElement | null | undefined) {
            if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
            const data: unknown = event.data;
            if (typeof data !== "object" || !data || !("universe" in data) || data.universe !== ARTIFACT_DRAWN) return;
            observe(frame, true);
        },
        document(element: HTMLElement | undefined) {
            observe(element, artifact.kind === "markdown" && !!element?.hasChildNodes());
        },
    };
}
