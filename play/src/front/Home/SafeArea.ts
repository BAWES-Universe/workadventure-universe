import type { Readable } from "svelte/store";
import { readable } from "svelte/store";

function safeArea(css: string, read: (probe: HTMLElement) => number): Readable<number> {
    return readable(0, (set) => {
        if (typeof document === "undefined") return;
        const probe = document.createElement("div");
        probe.style.cssText = `position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;${css}`;
        document.documentElement.appendChild(probe);
        const measure = () => set(read(probe));
        measure();
        window.addEventListener("resize", measure);
        return () => {
            window.removeEventListener("resize", measure);
            probe.remove();
        };
    });
}

/** What a phone's see-through status bar takes of the top of the screen (0 outside the installed app). */
export const safeTopStore = safeArea("width:0;height:env(safe-area-inset-top,0px)", (probe) => probe.offsetHeight);

/** What a phone on its side keeps for its camera at the side the tabs are on, or the other: it can be turned both ways. */
export const safeSideStore = safeArea(
    "height:0;width:max(env(safe-area-inset-left,0px),env(safe-area-inset-right,0px))",
    (probe) => probe.offsetWidth
);
