import type { OpenedArtifact } from "./ArtifactApi";
import { reportArtifactRender } from "./ArtifactApi";

/**
 * Frames fire load even for error pages. A valid drawing sent with an error status also decodes.
 * Require a single, fresh HTTP success for this file. Opaque and evicted results stay unknown.
 * Never ask the box to confirm its own load, or send it the receipt.
 */
function succeeded(element: HTMLIFrameElement | HTMLImageElement, started: number): boolean {
    const entries = performance.getEntriesByName?.(element.src, "resource") as PerformanceResourceTiming[] | undefined;
    const type = element instanceof HTMLImageElement ? "img" : "iframe";
    const loads = entries?.filter((entry) => entry.initiatorType === type && entry.startTime >= started);
    return loads?.length === 1 && loads[0].responseStatus === 200;
}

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
    const started = performance.now();
    let draws = 0;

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
        loaded(event: Event) {
            const element = event.currentTarget;
            if (!(element instanceof HTMLIFrameElement || element instanceof HTMLImageElement)) return;
            observe(
                element,
                event.isTrusted &&
                    element.src === version.url &&
                    succeeded(element, started) &&
                    (!(element instanceof HTMLImageElement) || (element.complete && element.naturalWidth > 0))
            );
        },
        document(element: HTMLElement | undefined) {
            observe(element, artifact.kind === "markdown" && !!element?.hasChildNodes());
        },
    };
}
