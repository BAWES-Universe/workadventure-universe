/**
 * The one-time note that people a universe allows can see who visited. It is shown once for each person and universe in this
 * browser, until it is closed with its button.
 */

const storageKey = (universe: string, person: string) => `visitNotice:${universe}:${person}`;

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
export function wasVisitNoticeClosed(universe: string, person: string): boolean {
    try {
        return localStorage.getItem(storageKey(universe, person)) !== null;
    } catch {
        return false;
    }
}

export function rememberVisitNoticeClosed(universe: string, person: string): void {
    try {
        localStorage.setItem(storageKey(universe, person), "1");
    } catch {
        // Not kept: it shows again on the next visit.
    }
}
