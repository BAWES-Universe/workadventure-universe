/** On the address the browser was sent to from "/" (play/src/pusher/services/HomeAddress.ts). */
export const HOME_PARAMETER = "home";

const OPENED_UNIVERSE_KEY = "openedUniverse";

/** Signing in on the first page comes back to an address of a room: this tab still remembers it opened Universe itself. */
export function rememberOpenedUniverse(): void {
    try {
        sessionStorage.setItem(OPENED_UNIVERSE_KEY, "1");
    } catch (e) {
        console.warn("Could not keep that this tab opened Universe itself", e);
    }
}

/** Whether this tab came back from that sign-in. Asked once: what is opened after it is what its address says. */
export function openedUniverseBefore(): boolean {
    try {
        const opened = sessionStorage.getItem(OPENED_UNIVERSE_KEY) !== null;
        sessionStorage.removeItem(OPENED_UNIVERSE_KEY);
        return opened;
    } catch (e) {
        console.warn("Could not read whether this tab opened Universe itself", e);
        return false;
    }
}

export interface HomeStartContext {
    /** Signed in to an account, not a guest. */
    signedIn: boolean;
    chatEnabled: boolean;
    /** The game runs inside another page (a preview, an embed). */
    embedded: boolean;
    /**
     * Whether the player opened Universe itself ("/", the installed app), or reloaded a page that only looked in. A link
     * to a room, the one they were in last too, is a wish to go there.
     */
    returning: boolean;
    /** The part of the address after "#": a start point, a person or a place to walk to. */
    hash: string;
    roomId: string;
    /** Universe's own address was opened just now, not loaded again by the browser. */
    openedNow: boolean;
    /** The room this tab walked into, if any: a reload must not put the player out of it. */
    walkedInto: string | undefined;
}

/**
 * Whether the app opens on the chats, looking in the room without being in it (see LookIn.ts). Everyone else (guests,
 * first visits, links to a room) arrives in the room as ever.
 */
export function opensOnHome(context: HomeStartContext): boolean {
    return (
        context.signedIn &&
        context.chatEnabled &&
        !context.embedded &&
        context.returning &&
        context.hash.replace("#", "") === "" &&
        (context.openedNow || context.walkedInto !== context.roomId)
    );
}

/** The path of a room's address ("/@/team/world/room"), without what follows it. Undefined when it is no address. */
export function roomIdOfUrl(url: string): string | undefined {
    try {
        return new URL(url).pathname.replace(/(.)\/$/, "$1");
    } catch {
        return undefined;
    }
}

/** Whether this page was loaded again (or brought back by the browser) rather than reached by a link or an address. */
export function pageWasReloaded(): boolean {
    const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    return navigation?.type === "reload" || navigation?.type === "back_forward";
}
