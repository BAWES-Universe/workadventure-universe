/**
 * OpenHereRow is shared by every tab. Scope the extension to the two artifact
 * hosts and leave all other rows (including files and embedded sites) alone.
 * The window's existing list keeps its pagination sentinel and scroll owner.
 */
export function dailyPublishing(row: HTMLElement) {
    const panel = row.parentElement;
    if (!panel || (!panel.classList.contains("your-artifacts") && !panel.classList.contains("artifact"))) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    // All children are attached after this row mounts. Keep the game graph out
    // of the common file viewer path.
    const start = panel.classList.contains("your-artifacts")
        ? import("./window").then(({ mount }) => mount)
        : import("./timeZone").then(({ sendTimeZone }) => sendTimeZone);
    void start
        .then((mount) => {
            if (!disposed) stop = mount(panel);
        })
        .catch(() => {
            /* A failed optional chunk must never block opening or publishing. */
        });
    return {
        destroy() {
            disposed = true;
            stop?.();
        },
    };
}
