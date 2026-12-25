/** Draws a sheet or a menu over the whole window it was opened in, not inside its scrolling list. */
export function overWindow(node: HTMLElement) {
    const panel =
        node.closest<HTMLElement>("[data-library-window]") ?? node.closest<HTMLElement>(".your-artifacts, .artifact");
    if (panel) panel.appendChild(node);
    return { destroy: () => node.remove() };
}
