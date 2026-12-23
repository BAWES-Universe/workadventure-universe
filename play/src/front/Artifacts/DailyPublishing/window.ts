import { get } from "svelte/store";
import { locale } from "../../../i18n/i18n-svelte";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { localUserStore } from "../../Connection/LocalUserStore";
import { activeCoWebsiteStore } from "../../Stores/CoWebsiteStore";
import GalleryWindow from "../Discover/GalleryWindow.svelte";
import { loadPersonal } from "./api";
import { dayDone, type ShareResult } from "./calendar";

type Listener = (result: ShareResult, creditedDate?: string) => Promise<void>;
let onShare: Listener | undefined;

// The separate gallery builders call this on an acknowledged action while Yours
// is open. Only pass creditedDate for an action whose result says dayEarned.
export function showSharingResult(result: ShareResult, creditedDate?: string) {
    return onShare?.(result, creditedDate);
}

export function mount(panel: HTMLElement) {
    const visible = () => !panel.classList.contains("hidden");
    if (panel.classList.contains("your-artifacts")) {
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
    // An owner may publish directly, before ever opening Yours. Register their
    // time zone when Share first becomes available, and remember only the date
    // they had not yet earned. Never infer completion from a button click.
    if (!localUserStore.isLogged()) return;
    let pendingDay: Promise<string | undefined> | undefined;
    let displayed: Element | null = null;
    let badge: HTMLElement | undefined;
    function update() {
        const owner = visible() && panel.querySelector('[data-testid="artifactShare"]');
        if (!visible()) pendingDay = undefined;
        const message = visible()
            ? panel.querySelector(':scope > [data-testid="artifactReceipt"] > .receipt-msg')
            : null;
        if (owner && !message && !pendingDay)
            pendingDay = loadPersonal()
                .then((me) => (dayDone(me) ? undefined : me.today))
                .catch(() => undefined);
        if (displayed === message) return;
        displayed = message;
        badge?.remove();
        const active = get(activeCoWebsiteStore);
        if (!message || !active || !("artifactId" in active) || !pendingDay) return;
        const before = pendingDay;
        pendingDay = undefined;
        void before
            .then(async (day) => {
                if (!day || displayed !== message) return;
                const me = await loadPersonal();
                const first = me.days.find((d) => d.date === me.today)?.items[0];
                if (
                    get(activeCoWebsiteStore) !== active ||
                    me.today !== day ||
                    !dayDone(me) ||
                    first?.artifactId !== active.artifactId ||
                    displayed !== message ||
                    !message.isConnected
                )
                    return;
                badge = document.createElement("strong");
                badge.textContent = wordsFor(get(locale)).done + " · ";
                message.prepend(badge);
            })
            .catch(() => {
                /* Keep the original publish receipt on network errors. */
            });
    }
    const watcher = new MutationObserver(update);
    watcher.observe(panel, { childList: true, subtree: true });
    const visibility = new MutationObserver(update);
    visibility.observe(panel, { attributes: true, attributeFilter: ["class"] });
    update();
    return () => {
        displayed = null;
        watcher.disconnect();
        visibility.disconnect();
        badge?.remove();
    };
}
