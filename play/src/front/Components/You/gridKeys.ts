/**
 * The keys of a group of tiles, as on the full screens: arrows walk the tiles (and pick the one they land on), Enter
 * saves. The tiles are the buttons with role="radio" inside the node.
 */
export function gridKeys(node: HTMLElement, save: () => void) {
    let onEnter = save;

    function onKeyDown(event: KeyboardEvent) {
        const tiles = Array.from(node.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
        const index = tiles.findIndex((tile) => tile === event.target);
        if (index === -1) return;
        if (event.key === "Enter") {
            event.preventDefault();
            tiles[index].click();
            onEnter();
            return;
        }
        const style = getComputedStyle(node);
        // A single row (phones) has no line above or below to go to
        const columns = style.display === "grid" ? style.gridTemplateColumns.split(" ").length : tiles.length;
        const rtl = style.direction === "rtl";
        let next: number;
        if (event.key === "ArrowLeft") next = index + (rtl ? 1 : -1);
        else if (event.key === "ArrowRight") next = index + (rtl ? -1 : 1);
        else if (event.key === "ArrowUp") next = index - columns;
        else if (event.key === "ArrowDown") next = index + columns;
        else return;
        event.preventDefault();
        next = Math.min(Math.max(next, 0), tiles.length - 1);
        if (next === index) return;
        tiles[next].focus();
        tiles[next].click();
    }

    node.addEventListener("keydown", onKeyDown);
    return {
        update(next: () => void) {
            onEnter = next;
        },
        destroy() {
            node.removeEventListener("keydown", onKeyDown);
        },
    };
}
