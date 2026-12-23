/** What an avatar needs under its middle to be seen whole: its feet, and a little of the floor. */
const UNDER_AVATAR = 40;

/**
 * How far the view may go below the map, in the map's own pixels, when a page or the phone's buttons cover the lower part
 * of the screen: only as far as it takes to keep the avatar above them. Anywhere but on the map's last rows that is
 * nothing, and the map goes on under the buttons to the edge of the screen.
 */
export function roomBelowMap({
    mapHeight,
    viewHeight,
    covered,
    avatarY,
}: {
    mapHeight: number;
    viewHeight: number;
    /** How much of the view is covered. */
    covered: number;
    /** Where the avatar's middle is. Without one, all of the map can come up above what covers it. */
    avatarY: number | undefined;
}): number {
    // A map smaller than what is left of the view sits in the middle of that.
    if (mapHeight <= viewHeight - covered || avatarY === undefined) return covered;
    const needed = avatarY + UNDER_AVATAR + covered - mapHeight;
    // The view itself always fits.
    return Math.min(covered, Math.max(needed, viewHeight - mapHeight, 0));
}
