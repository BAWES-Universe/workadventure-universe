/**
 * The square a small device shows: the game's address with `#device=<secret>`. The secret is taken out of the address at
 * once and kept in this tab until the player is signed in, then the link page opens in Orbit. The sign-in page comes
 * back to the same tab; another tab, or this one once closed, has nothing. It gives nothing by itself: Orbit still asks
 * for the digits on the device's screen and for a press on the device.
 */
const KEY = "deviceLink";
const PARAMETER = "device";
/** As long as Orbit keeps the link open; after that the square is scanned again. */
const KEPT_MS = 10 * 60 * 1000;

interface Waiting {
    secret: string;
    at: number;
    /** The sign-in page was already shown for it: someone who comes back without signing in is not sent again. */
    askedToSignIn?: boolean;
}

/** A sign-in that is offered, not required: the room stays in the history behind it, so Back returns there. */
export class OptionalSignIn extends URL {}

let expiry: ReturnType<typeof setTimeout> | undefined;

function read(now = Date.now()): Waiting | null {
    try {
        const stored = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<Waiting> | null;
        if (!stored || typeof stored.secret !== "string" || typeof stored.at !== "number") return null;
        if (now - stored.at > KEPT_MS) {
            sessionStorage.removeItem(KEY);
            return null;
        }
        return { secret: stored.secret, at: stored.at, askedToSignIn: stored.askedToSignIn === true };
    } catch {
        return null;
    }
}

function write(waiting: Waiting): boolean {
    try {
        sessionStorage.setItem(KEY, JSON.stringify(waiting));
        return true;
    } catch {
        // Storage blocked: the link can't wait through a sign-in, and the square is scanned again after it.
        return false;
    }
}

/** Drops it when its ten minutes are over, also while the page just sits open. */
function dropWhenOver(now: number): void {
    const waiting = read(now);
    if (!waiting) return;
    clearTimeout(expiry);
    expiry = setTimeout(forgetDeviceLink, waiting.at + KEPT_MS - now);
}

/**
 * Takes the secret out of the address, if it carries one, and keeps it. Called on every load: one kept from before is
 * dropped here if its time is over.
 */
export function captureDeviceLink(now = Date.now()): void {
    takeFromAddress(now);
    dropWhenOver(now);
}

function takeFromAddress(now: number): void {
    const parts = window.location.hash.slice(1).split("&");
    const isDevice = (part: string) => part.startsWith(`${PARAMETER}=`);
    const found = parts.filter(isDevice);
    if (found.length === 0) return;
    // Every one of them leaves the address, whichever is kept
    const rest = parts.filter((part) => !isDevice(part) && part !== "").join("&");
    history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.search + (rest ? `#${rest}` : "")
    );
    const secret = found
        .map((part) => part.slice(PARAMETER.length + 1))
        .find((value) => /^[A-Za-z0-9_-]{20,100}$/.test(value));
    if (secret) write({ secret, at: now });
}

export function pendingDeviceLink(): string | null {
    return read()?.secret ?? null;
}

/** True once for each scan: the sign-in page should be shown for it now. Never when that could not be noted. */
export function takeDeviceLinkSignIn(): boolean {
    const waiting = read();
    if (!waiting || waiting.askedToSignIn) return false;
    return write({ ...waiting, askedToSignIn: true });
}

export function forgetDeviceLink(): void {
    try {
        sessionStorage.removeItem(KEY);
    } catch {
        // Nothing kept, then.
    }
}
