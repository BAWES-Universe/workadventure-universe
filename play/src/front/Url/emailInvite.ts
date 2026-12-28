/**
 * The link in an invitation email: the game's address with `#emailInvite=<token>`. The token is taken out of the address
 * at once and kept on this device until the player is signed in, then the invitation opens in Orbit, which checks who
 * they are. It is only a pointer: it gives nothing by itself.
 *
 * It is kept twice: for the tab the link opened in, so two links opened in two tabs each open in their own, and for the
 * whole device, because signing up can end in a new tab (the link that confirms the address).
 */
const KEY = "emailInvite";
/** The last one that was opened, so that a tab which still keeps it does not open it again. */
const OPENED_KEY = "emailInviteOpened";
const PARAMETER = "emailInvite";
/** Long enough to sign up and confirm an address; after that the link in the email is pressed again. */
const KEPT_MS = 24 * 60 * 60 * 1000;

interface Waiting {
    token: string;
    at: number;
    /** The sign-in page was already shown for it: someone who comes back without signing in is not sent again. */
    askedToSignIn?: boolean;
}

type Place = "sessionStorage" | "localStorage";
/** This tab's own first. */
const PLACES: readonly Place[] = ["sessionStorage", "localStorage"];

function readFrom(place: Place, key = KEY): Waiting | null {
    try {
        const stored = JSON.parse(window[place].getItem(key) ?? "null") as Partial<Waiting> | null;
        if (!stored || typeof stored.token !== "string" || typeof stored.at !== "number") return null;
        if (Date.now() - stored.at > KEPT_MS) {
            window[place].removeItem(key);
            return null;
        }
        return { token: stored.token, at: stored.at, askedToSignIn: stored.askedToSignIn === true };
    } catch {
        return null;
    }
}

function read(): Waiting | null {
    const opened = readFrom("localStorage", OPENED_KEY)?.token;
    const own = readFrom("sessionStorage");
    if (own && own.token !== opened) return own;
    const shared = readFrom("localStorage");
    if (!shared || shared.token === opened) return null;
    // This tab's own from now on: a link pressed in another tab meanwhile does not take its place
    writeTo("sessionStorage", shared);
    return shared;
}

function writeTo(place: Place, waiting: Waiting, key = KEY): void {
    try {
        window[place].setItem(key, JSON.stringify(waiting));
    } catch {
        // Storage blocked: the invitation can't wait through a sign-in, and the email's link is pressed again after it.
    }
}

/** Takes the token out of the address, if it carries one, and keeps it. */
export function captureEmailInvite(now = Date.now()): void {
    const parts = window.location.hash.slice(1).split("&");
    const found = parts.find((part) => part.startsWith(`${PARAMETER}=`));
    if (!found) return;
    const rest = parts.filter((part) => part !== found && part !== "").join("&");
    history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.search + (rest ? `#${rest}` : "")
    );
    const token = found.slice(PARAMETER.length + 1);
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return;
    // Pressed again: it is to open again
    removeFrom("localStorage", token, OPENED_KEY);
    for (const place of PLACES) writeTo(place, { token, at: now });
}

export function pendingEmailInvite(): string | null {
    return read()?.token ?? null;
}

/** True once for each link pressed: the sign-in page should be shown for it now. */
export function takeEmailInviteSignIn(): boolean {
    const waiting = read();
    if (!waiting || waiting.askedToSignIn) return false;
    for (const place of PLACES)
        if (readFrom(place)?.token === waiting.token) writeTo(place, { ...waiting, askedToSignIn: true });
    return true;
}

/** It has been opened. Another one, from a link pressed in another tab meanwhile, stays. */
export function forgetEmailInvite(token: string): void {
    writeTo("localStorage", { token, at: Date.now() }, OPENED_KEY);
    for (const place of PLACES) removeFrom(place, token);
}

function removeFrom(place: Place, token: string, key = KEY): void {
    if (readFrom(place, key)?.token !== token) return;
    try {
        window[place].removeItem(key);
    } catch {
        // Nothing kept, then.
    }
}
