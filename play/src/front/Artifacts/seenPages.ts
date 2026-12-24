/**
 * Proof that this browser really opened a page by its link, as Orbit answered it. Sent back when the page is asked for
 * again, so a page its owner has since taken back can say so. Someone without it hears only "can't open".
 */
const KEY = "universe.seenPages";
/** The newest ones kept: an older page just answers "can't open", as before. */
const KEPT = 200;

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
    return read().find(([page]) => page === id)?.[1];
}

export function rememberSeenPage(id: string, proof: string | undefined): void {
    if (!proof || seenProofOf(id) === proof) return;
    try {
        const others = read().filter(([page]) => page !== id);
        localStorage.setItem(KEY, JSON.stringify([...others, [id, proof]].slice(-KEPT)));
    } catch {
        // No storage (private window, full): nothing is remembered
    }
}

/** On sign-out: the next person on this device learns nothing of what was opened before them. */
export function forgetSeenPages(): void {
    try {
        localStorage.removeItem(KEY);
    } catch {
        // No storage: nothing was remembered
    }
}
