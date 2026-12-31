import { tick } from "svelte";
import { focusLost } from "./Saved/focus";

/**
 * Discover, Library and Yours share one bar at the top of their window (Khalid, 31 Dec 2026): the tabs are its title, and
 * a page opened from there takes their place with a way back. What goes in the bar is written by whoever owns it (the
 * tabs by DailyPublishing, a page by itself) and moved there, so each still works where there is no such bar.
 */
export function intoTop(node: HTMLElement, where: "tabs" | "page") {
    let gone = false;
    function move() {
        const slot = node.closest(".your-artifacts")?.querySelector(`[data-top="${where}"]`);
        if (!slot) return false;
        const active = document.activeElement;
        slot.appendChild(node);
        // Moving a node takes the keyboard off what is in it
        if (active instanceof HTMLElement && node.contains(active)) active.focus({ preventScroll: true });
        return true;
    }
    // Where it is drawn may not be in the window yet
    if (!move()) {
        tick()
            .then(() => {
                if (!gone) move();
            })
            .catch((error) => console.error(error));
    }
    return {
        destroy: () => {
            gone = true;
            node.remove();
        },
    };
}

const byTestId = (root: Element, id: string) =>
    Array.from(root.querySelectorAll<HTMLElement>("[data-testid]")).filter((node) => node.dataset.testid === id);

/**
 * Remembers where a person is, before a page opens over it, and answers the way back there: the same scroll position, and
 * the keyboard on what was tapped. What was under may be read again first, so it is tried until the list is tall enough
 * or the person does something else. Where what was tapped does not come back, the keyboard goes to what holds it.
 */
export function keepPlace(inside: HTMLElement | undefined): () => void {
    const list = inside?.closest<HTMLElement>(".list") ?? inside?.parentElement ?? undefined;
    const root = inside?.closest<HTMLElement>(".your-artifacts") ?? inside;
    const top = list?.scrollTop ?? 0;
    const active = document.activeElement;
    const from = active instanceof HTMLElement && root?.contains(active) ? active : undefined;
    const testid = from?.dataset.testid;
    const at = root && from && testid ? byTestId(root, testid).indexOf(from) : -1;
    const text = from?.textContent;
    return () => {
        let tries = 0;
        let stopped = false;
        const events = ["pointerdown", "wheel", "touchstart", "keydown"];
        const stop = () => {
            stopped = true;
            for (const name of events) window.removeEventListener(name, stop, true);
        };
        for (const name of events) window.addEventListener(name, stop, true);
        const attempt = () => {
            if (stopped) return;
            let done = true;
            if (list) {
                list.scrollTop = top;
                done = Math.abs(list.scrollTop - top) <= 1;
            }
            if (from && focusLost()) {
                const again = from.isConnected
                    ? from
                    : root && testid
                    ? byTestId(root, testid).filter((node) => node.textContent === text)[0] ??
                      byTestId(root, testid)[at]
                    : undefined;
                if (again) again.focus({ preventScroll: true });
                else if (testid) done = false;
            }
            // Five seconds: a page that has not come back by then is not coming back as it was
            if (done || ++tries >= 100) {
                stop();
                if (focusLost()) inside?.focus({ preventScroll: true });
            } else setTimeout(attempt, 50);
        };
        tick()
            .then(attempt)
            .catch((error) => console.error(error));
    };
}
