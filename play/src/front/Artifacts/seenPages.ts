/**
 * Proof that this browser really opened a page by its link, as Orbit answered it. Sent back when the page is asked for
 * again, so a page its owner has since taken back can say so. Someone without it hears only "can't open".
 */
const KEY = "universe.seenPages";
/** The account that was last signed in here. Nothing while only guests have been. */
const OWNER_KEY = "universe.seenPagesOwner";
/** The newest ones kept: an older page just answers "can't open", as before. */
const KEPT = 200;
/** Set when a change of person could not be written down: until one is, nothing here is read or added. */
const UNSETTLED_KEY = "universe.seenPagesUnsettled";
let unsettled = false;
/** When the list was last taken from someone, so a page loaded before then adds nothing to it. */
const CHANGED_KEY = "universe.seenPagesChangedAt";
/** The change this page made itself, which does not make it an older page. */
let changedHere: string | null = null;
/** Set on sign-out, which leaves this page a moment longer: an answer still on its way adds nothing. */
let signedOut = false;

function noteChange(): void {
    changedHere = String(Date.now());
    try {
        localStorage.setItem(CHANGED_KEY, changedHere);
    } catch {
        // Other open pages are not told
    }
}

/** Whether this page may add to the list. */
function mayAdd(): boolean {
    if (signedOut || isUnsettled()) return false;
    try {
        const changed = localStorage.getItem(CHANGED_KEY);
        return changed === null || changed === changedHere || Number(changed) <= performance.timeOrigin;
    } catch {
        return false;
    }
}

function setUnsettled(value: boolean): void {
    unsettled = value;
    // Kept for the tab too, so the next page load in it knows
    try {
        if (value) sessionStorage.setItem(UNSETTLED_KEY, "1");
        else sessionStorage.removeItem(UNSETTLED_KEY);
    } catch {
        // Only this page load knows
    }
}

function isUnsettled(): boolean {
    try {
        return unsettled || sessionStorage.getItem(UNSETTLED_KEY) !== null;
    } catch {
        return unsettled;
    }
}

function read(): [string, string][] {
    try {
        const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
        if (!Array.isArray(kept)) return [];
        return kept.filter(
            (entry): entry is [string, string] =>
                Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string"
        );
    } catch {
        return [];
    }
}

export function seenProofOf(id: string): string | undefined {
    if (isUnsettled()) return undefined;
    return read().find(([page]) => page === id)?.[1];
}

export function rememberSeenPage(id: string, proof: string | undefined): void {
    if (!proof || !mayAdd() || seenProofOf(id) === proof) return;
    try {
        const others = read().filter(([page]) => page !== id);
        localStorage.setItem(KEY, JSON.stringify([...others, [id, proof]].slice(-KEPT)));
    } catch {
        // No storage (private window, full): nothing is remembered
    }
}

/** Whether the list of opened pages is gone for certain. */
function removePages(): boolean {
    try {
        localStorage.removeItem(KEY);
        return true;
    } catch {
        // Emptying it does as well
    }
    try {
        localStorage.setItem(KEY, "[]");
        return true;
    } catch {
        return false;
    }
}

function removeOwner(): void {
    try {
        localStorage.removeItem(OWNER_KEY);
    } catch {
        // It stays, and the next person who is not them forgets again
    }
}

/** On sign-out: the next person on this device learns nothing of what was opened before them. */
export function forgetSeenPages(): void {
    signedOut = true;
    noteChange();
    // The owner is only removed along with the pages
    const removed = removePages();
    if (removed) removeOwner();
    setUnsettled(!removed);
}

/**
 * Each time the game learns who is playing. What an account opened is forgotten unless this is that account. Pages
 * opened as a guest stay, as long as a sign-in can be written down beside them.
 */
export function claimSeenPages(userUuid: string, signedIn: boolean): void {
    signedOut = false;
    let owner: string | null | undefined;
    try {
        owner = localStorage.getItem(OWNER_KEY);
    } catch {
        // Unreadable: nobody can say the pages are this person's
    }
    const theirs = owner !== undefined && (owner ? owner === userUuid : !isUnsettled());
    if (!theirs) {
        noteChange();
        if (!removePages()) return setUnsettled(true);
        // An account is written over the old owner below
        if (!signedIn) removeOwner();
    }
    if (signedIn && owner !== userUuid) {
        try {
            localStorage.setItem(OWNER_KEY, userUuid);
        } catch {
            removePages();
            return setUnsettled(true);
        }
    }
    setUnsettled(false);
}
