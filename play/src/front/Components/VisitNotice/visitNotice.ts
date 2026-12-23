/**
 * The one-time note that the people who run a universe can see who visited. It is shown once for each universe in this browser,
 * until it is closed with its button.
 */

const storageKey = (universe: string) => `visitNotice:${universe}`;

/** The universe of a room address (`/@/universe/world/room`), or undefined for a room that belongs to none. */
export function universeOfRoom(roomUrl: string | undefined): string | undefined {
    if (!roomUrl) return undefined;
    try {
        const [, at, universe] = new URL(roomUrl).pathname.split("/");
        return at === "@" && universe ? universe : undefined;
    } catch {
        return undefined;
    }
}

/** Storage can be refused (a private window, a full disk): then the note shows again, which is the safe side. */
export function wasVisitNoticeClosed(universe: string): boolean {
    try {
        return localStorage.getItem(storageKey(universe)) !== null;
    } catch {
        return false;
    }
}

export function rememberVisitNoticeClosed(universe: string): void {
    try {
        localStorage.setItem(storageKey(universe), "1");
    } catch {
        // Not kept: it shows again on the next visit.
    }
}
