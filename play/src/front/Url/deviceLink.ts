/**
 * The square a small device shows: the game's address with `#device=<secret>`. The secret is taken out of the address at
 * once and kept on this device until the player is signed in, then the link page opens in Orbit. It gives nothing by
 * itself: Orbit still asks for the digits on the device's screen and for a press on the device.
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

function read(now = Date.now()): Waiting | null {
    try {
        const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Waiting> | null;
        if (!stored || typeof stored.secret !== "string" || typeof stored.at !== "number") return null;
        if (now - stored.at > KEPT_MS) {
            localStorage.removeItem(KEY);
            return null;
        }
        return { secret: stored.secret, at: stored.at, askedToSignIn: stored.askedToSignIn === true };
    } catch {
        return null;
    }
}

function write(waiting: Waiting): void {
    try {
        localStorage.setItem(KEY, JSON.stringify(waiting));
    } catch {
        // Storage blocked: the link can't wait through a sign-in, and the square is scanned again after it.
    }
}

/** Takes the secret out of the address, if it carries one, and keeps it. */
export function captureDeviceLink(now = Date.now()): void {
    const parts = window.location.hash.slice(1).split("&");
    const found = parts.find((part) => part.startsWith(`${PARAMETER}=`));
    if (!found) return;
    const rest = parts.filter((part) => part !== found && part !== "").join("&");
    history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.search + (rest ? `#${rest}` : "")
    );
    const secret = found.slice(PARAMETER.length + 1);
    if (/^[A-Za-z0-9_-]{20,100}$/.test(secret)) write({ secret, at: now });
}

export function pendingDeviceLink(): string | null {
    return read()?.secret ?? null;
}

/** True once for each scan: the sign-in page should be shown for it now. */
export function takeDeviceLinkSignIn(): boolean {
    const waiting = read();
    if (!waiting || waiting.askedToSignIn) return false;
    write({ ...waiting, askedToSignIn: true });
    return true;
}

export function forgetDeviceLink(): void {
    try {
        localStorage.removeItem(KEY);
    } catch {
        // Nothing kept, then.
    }
}
