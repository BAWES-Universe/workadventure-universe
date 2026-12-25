import type { Readable } from "svelte/store";
import { readable } from "svelte/store";

/** False while the device says it has no connection at all. */
export const internetStore: Readable<boolean> = readable(true, (set) => {
    const read = () => set(navigator.onLine);
    read();
    window.addEventListener("online", read);
    window.addEventListener("offline", read);
    return () => {
        window.removeEventListener("online", read);
        window.removeEventListener("offline", read);
    };
});
