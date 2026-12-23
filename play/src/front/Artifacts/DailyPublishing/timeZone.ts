import { localUserStore } from "../../Connection/LocalUserStore";
import { loadPersonal } from "./api";

/**
 * An owner may publish from one artifact before ever opening Yours. Reading their
 * days as Share appears gives Orbit their time zone, so that publish counts on
 * their own day and not the UTC one.
 */
export function sendTimeZone(panel: HTMLElement) {
    if (!localUserStore.isLogged()) return;
    const watcher = new MutationObserver(send);
    function send() {
        if (panel.classList.contains("hidden") || !panel.querySelector('[data-testid="artifactShare"]')) return;
        watcher.disconnect();
        void loadPersonal().catch(() => {
            /* Publishing works without it; the next window asks again. */
        });
    }
    watcher.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    send();
    return () => watcher.disconnect();
}
