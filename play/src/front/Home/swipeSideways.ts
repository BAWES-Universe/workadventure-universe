/** How far a finger goes across before it asks for the next page: less is a tap that slipped. */
const FAR_ENOUGH_PX = 60;

/**
 * A finger that goes sideways over a page: on to the next one (1), or back to the one before (-1). Towards where a line
 * of text begins is on, so in Arabic it is the other way around. The browser does not take it for its own "back".
 */
export function swipeSideways(page: HTMLElement, onSwipe: ((step: 1 | -1) => void) | undefined) {
    let act = onSwipe;
    let from: { x: number; y: number } | undefined;
    let sideways = false;

    const start = ({ touches }: TouchEvent) => {
        from = touches.length === 1 ? { x: touches[0].clientX, y: touches[0].clientY } : undefined;
        sideways = false;
    };
    const move = (event: TouchEvent) => {
        if (!from || !act) return;
        const across = Math.abs(event.touches[0].clientX - from.x);
        const along = Math.abs(event.touches[0].clientY - from.y);
        if (!sideways && Math.max(across, along) > 8) {
            sideways = across > along * 1.5;
            if (!sideways) from = undefined;
        }
        if (sideways && event.cancelable) event.preventDefault();
    };
    const end = ({ changedTouches }: TouchEvent) => {
        if (!from || !sideways) return;
        const across = changedTouches[0].clientX - from.x;
        from = undefined;
        if (Math.abs(across) < FAR_ENOUGH_PX) return;
        const forward = getComputedStyle(page).direction === "rtl" ? across > 0 : across < 0;
        act?.(forward ? 1 : -1);
    };

    page.addEventListener("touchstart", start, { passive: true });
    page.addEventListener("touchmove", move, { passive: false });
    page.addEventListener("touchend", end);
    return {
        update: (next: typeof onSwipe) => (act = next),
        destroy: () => {
            page.removeEventListener("touchstart", start);
            page.removeEventListener("touchmove", move);
            page.removeEventListener("touchend", end);
        },
    };
}
