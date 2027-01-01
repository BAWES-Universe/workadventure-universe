import { tick } from "svelte";

/** Whether the keyboard is on nothing: what it was on has gone, moved or been switched off. */
export function focusLost() {
    const { activeElement: on, body } = document;
    // Some browsers leave it on a button that was switched off, where no key does anything
    return !on || on === body || on.matches(":disabled");
}

/**
 * Remembers which control the keyboard is on, and answers a way back to it for when the list has been drawn again.
 * Where that control is gone or off, it is the nearest one in the same row, then the row that took its place, then
 * the whole list. Focus that went somewhere else in the meantime stays there.
 */
export function holdPlace(list: HTMLElement): () => Promise<void> {
    const from = document.activeElement;
    if (!(from instanceof HTMLElement) || !list.contains(from)) return () => Promise.resolve();
    const row = from.closest("article");
    const rows = () => Array.from(list.querySelectorAll("article"));
    const at = row ? rows().indexOf(row) : -1;
    return async () => {
        await tick();
        if (!focusLost()) return;
        const usable = "button:not(:disabled)";
        const inRow = (place: Element | null | undefined) =>
            place?.querySelector<HTMLElement>(".buttons " + usable) ?? undefined;
        const now = rows();
        const target =
            (list.contains(from) && from.matches(usable) ? from : undefined) ??
            (row && list.contains(row) ? inRow(row) : undefined) ??
            (at >= 0 ? inRow(now[Math.min(at, now.length - 1)]) : undefined) ??
            list;
        target.focus({ preventScroll: target === list });
    };
}
