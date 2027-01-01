import { get } from "svelte/store";
import { locale } from "../../../i18n/i18n-svelte";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { localUserStore } from "../../Connection/LocalUserStore";
import { activeCoWebsiteStore } from "../../Stores/CoWebsiteStore";
import { loadPersonal } from "./api";
import { dayDone } from "./calendar";

/**
 * An owner may publish from one artifact before ever opening Yours. Reading their
 * days as Share appears gives Orbit their time zone, and remembers a day they had
 * not yet earned, so the publish receipt can say "Done today" when this publish
 * earned it. Never infer completion from a button click.
 */
export function doneToday(panel: HTMLElement) {
    if (!localUserStore.isLogged()) return;
    const visible = () => !panel.classList.contains("hidden");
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
    watcher.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    update();
    return () => watcher.disconnect();
}
