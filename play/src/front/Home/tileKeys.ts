/**
 * The arrows in a grid of choices, where one is picked: they pick the next one over, or the one a row up or down, and
 * bring it into view. Tab enters the grid once, at the picked one.
 */
export function tileKeys(grid: HTMLElement): { destroy: () => void } {
    const onKeydown = (event: KeyboardEvent) => {
        const tiles = [...grid.querySelectorAll<HTMLElement>('[role="radio"]')];
        const at = tiles.findIndex((tile) => tile === document.activeElement);
        if (at === -1) return;
        const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
        const forward = getComputedStyle(grid).direction === "rtl" ? -1 : 1;
        const steps: Record<string, number> = {
            ArrowRight: forward,
            ArrowLeft: -forward,
            ArrowDown: columns,
            ArrowUp: -columns,
        };
        const step = steps[event.key];
        if (step === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        const next = tiles[Math.min(Math.max(at + step, 0), tiles.length - 1)];
        next.click();
        next.focus();
        next.scrollIntoView({ block: "nearest" });
    };
    grid.addEventListener("keydown", onKeydown);
    return { destroy: () => grid.removeEventListener("keydown", onKeydown) };
}
