/**
 * The link in an invitation email: the game's address with `#emailInvite=<token>`. The token is taken out of the address
 * at once and kept on this device until the player is signed in, then the invitation opens in Orbit, which checks who
 * they are. It is only a pointer: it gives nothing by itself.
 *
 * It is kept twice: for the tab the link opened in, so two links opened in two tabs each open in their own, and for the
 * whole device, because signing up can end in a new tab (the link that confirms the address).
 */
const KEY = "emailInvite";
/** The ones that were opened, so that a tab which still keeps one does not open it again. */
const OPENED_KEY = "emailInviteOpened";
const PARAMETER = "emailInvite";
/** Long enough to sign up and confirm an address; after that the link in the email is pressed again. */
const KEPT_MS = 24 * 60 * 60 * 1000;

/** One press of an email's link. The same link pressed again is another one, and opens again. */
export interface EmailInvite {
    token: string;
    /** When it was pressed. */
    at: number;
}

interface Waiting extends EmailInvite {
    /** The sign-in page was already shown for it: someone who comes back without signing in is not sent again. */
    askedToSignIn?: boolean;
}

type Place = "sessionStorage" | "localStorage";
/** This tab's own first. */
const PLACES: readonly Place[] = ["sessionStorage", "localStorage"];

function readFrom(place: Place): Waiting | null {
    try {
        const stored = JSON.parse(window[place].getItem(KEY) ?? "null") as Partial<Waiting> | null;
        if (!stored || typeof stored.token !== "string" || typeof stored.at !== "number") return null;
        if (Date.now() - stored.at > KEPT_MS) {
            window[place].removeItem(KEY);
            return null;
        }
        return { token: stored.token, at: stored.at, askedToSignIn: stored.askedToSignIn === true };
    } catch {
        return null;
    }
}

/** The presses that were opened, the last one for each link. One is kept for as long as a tab can still keep it. */
function readOpened(): EmailInvite[] {
    try {
        const stored = JSON.parse(window.localStorage.getItem(OPENED_KEY) ?? "null") as unknown;
        if (!Array.isArray(stored)) return [];
        return (stored as (Partial<EmailInvite> | null)[]).filter(
            (opened): opened is EmailInvite =>
                typeof opened?.token === "string" && typeof opened.at === "number" && Date.now() - opened.at <= KEPT_MS
        );
    } catch {
        return [];
    }
}

/** Whether this press of the link was opened, in this tab or in another. */
export function emailInviteWasOpened(invite: EmailInvite): boolean {
    return readOpened().some((opened) => opened.token === invite.token && opened.at >= invite.at);
}

function read(): Waiting | null {
    const own = readFrom("sessionStorage");
    if (own && !emailInviteWasOpened(own)) return own;
    const shared = readFrom("localStorage");
    if (!shared || emailInviteWasOpened(shared)) return null;
    // This tab's own from now on: a link pressed in another tab meanwhile does not take its place
    writeTo("sessionStorage", shared);
    return shared;
}

function writeTo(place: Place, waiting: Waiting): void {
    try {
        window[place].setItem(KEY, JSON.stringify(waiting));
    } catch {
        // Storage blocked: the invitation can't wait through a sign-in, and the email's link is pressed again after it.
    }
}

/** Takes the token out of the address, if it carries one, and keeps it. */
export function captureEmailInvite(now = Date.now()): void {
    const parts = window.location.hash.slice(1).split("&");
    const isInvite = (part: string) => part.startsWith(`${PARAMETER}=`);
    const found = parts.find(isInvite);
    if (!found) return;
    const rest = parts.filter((part) => !isInvite(part) && part !== "").join("&");
    history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.search + (rest ? `#${rest}` : "")
    );
    const token = found.slice(PARAMETER.length + 1);
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return;
    // Pressed again: it is to open again, so it is always later than the press that was opened
    const opened = readOpened().find((candidate) => candidate.token === token);
    const at = opened ? Math.max(now, opened.at + 1) : now;
    for (const place of PLACES) writeTo(place, { token, at });
}

export function pendingEmailInvite(): EmailInvite | null {
    const waiting = read();
    return waiting && { token: waiting.token, at: waiting.at };
}

/** True once for each link pressed: the sign-in page should be shown for it now. */
export function takeEmailInviteSignIn(): boolean {
    const waiting = read();
    if (!waiting || waiting.askedToSignIn) return false;
    for (const place of PLACES)
        if (readFrom(place)?.token === waiting.token) writeTo(place, { ...waiting, askedToSignIn: true });
    return true;
}

/** It has been opened. Another one, from a link (this one too) pressed in another tab meanwhile, stays. */
export function forgetEmailInvite({ token, at }: EmailInvite): void {
    try {
        const others = readOpened().filter((opened) => opened.token !== token || opened.at > at);
        const later = others.some((opened) => opened.token === token);
        window.localStorage.setItem(OPENED_KEY, JSON.stringify(later ? others : [...others, { token, at }]));
    } catch {
        // Storage blocked: no other tab could keep it either.
    }
    for (const place of PLACES) {
        const kept = readFrom(place);
        if (kept?.token !== token || kept.at > at) continue;
        try {
            window[place].removeItem(KEY);
        } catch {
            // Nothing kept, then.
        }
    }
}
