import GalleryWindow from "../Discover/GalleryWindow.svelte";
import type { ShareResult } from "./calendar";

type Listener = (result: ShareResult, creditedDate?: string) => Promise<void>;
let onShare: Listener | undefined;

// The separate gallery builders call this on an acknowledged action while Yours
// is open. Only pass creditedDate for an action whose result says dayEarned.
export function showSharingResult(result: ShareResult, creditedDate?: string) {
    return onShare?.(result, creditedDate);
}

export function mount(panel: HTMLElement) {
    const visible = () => !panel.classList.contains("hidden");
    const target = panel.querySelector<HTMLElement>(":scope > .list");
    if (!target) return;
    const shell = new GalleryWindow({
        target,
        anchor: target.firstElementChild ?? undefined,
        props: { visible: visible() },
    });
    const listener: Listener = (result, date) => (visible() ? shell.shared(result, date) : Promise.resolve());
    onShare = listener;
    const watcher = new MutationObserver(() => shell.$set({ visible: visible() }));
    watcher.observe(panel, { attributes: true, attributeFilter: ["class"] });
    return () => {
        watcher.disconnect();
        if (onShare === listener) onShare = undefined;
        shell.$destroy();
    };
}
