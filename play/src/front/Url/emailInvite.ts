/**
 * The link in an invitation email: the game's address with `#emailInvite=<token>`. The token is taken out of the address
 * at once and kept on this device until the player is signed in, then the invitation opens in Orbit, which checks who
 * they are. It is only a pointer: it gives nothing by itself.
 */
const KEY = "emailInvite";
const PARAMETER = "emailInvite";
/** Long enough to sign up and confirm an address; after that the link in the email is pressed again. */
const KEPT_MS = 24 * 60 * 60 * 1000;

interface Waiting {
    token: string;
    at: number;
    /** The sign-in page was already shown for it: someone who comes back without signing in is not sent again. */
    askedToSignIn?: boolean;
}

function read(now = Date.now()): Waiting | null {
    try {
        const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Waiting> | null;
        if (!stored || typeof stored.token !== "string" || typeof stored.at !== "number") return null;
        if (now - stored.at > KEPT_MS) {
            localStorage.removeItem(KEY);
            return null;
        }
        return { token: stored.token, at: stored.at, askedToSignIn: stored.askedToSignIn === true };
    } catch {
        return null;
    }
}

function write(waiting: Waiting): void {
    try {
        localStorage.setItem(KEY, JSON.stringify(waiting));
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
    if (/^[A-Za-z0-9_-]{20,100}$/.test(token)) write({ token, at: now });
}

export function pendingEmailInvite(): string | null {
    return read()?.token ?? null;
}

/** True once for each link pressed: the sign-in page should be shown for it now. */
export function takeEmailInviteSignIn(): boolean {
    const waiting = read();
    if (!waiting || waiting.askedToSignIn) return false;
    write({ ...waiting, askedToSignIn: true });
    return true;
}

export function forgetEmailInvite(): void {
    try {
        localStorage.removeItem(KEY);
    } catch {
        // Nothing kept, then.
    }
}
