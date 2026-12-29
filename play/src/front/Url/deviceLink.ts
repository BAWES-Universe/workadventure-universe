/**
 * Two ways into a device's page in Orbit, both kept in this tab until the player is signed in:
 *
 * - the square a device shows, `#device=<secret>`. The secret gives nothing by itself: Orbit still asks for the digits on
 *   the device's screen and for a press on the device.
 * - a tapped notification about one of the person's devices, `#my-device=<id>`. It names a page and nothing more.
 *
 * Either is taken out of the address at once. The sign-in page comes back to the same tab; another tab, or this one once
 * closed, has nothing.
 */
const KEY = "deviceLink";
const PARAMETER = "device";
const PAGE_PARAMETER = "my-device";
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** As long as Orbit keeps the link open; after that the square is scanned again. */
const KEPT_MS = 10 * 60 * 1000;

interface Waiting {
    secret?: string;
    device?: string;
    at: number;
    /** The sign-in page was already shown for it: someone who comes back without signing in is not sent again. */
    askedToSignIn?: boolean;
}

/** A sign-in that is offered, not required: the room stays in the history behind it, so Back returns there. */
export class OptionalSignIn extends URL {}

/** An Orbit page, and what reaches it after a #. */
export interface DevicePage {
    path: string;
    fragment: string;
}

export const ownDevicePage = (device: string): DevicePage => ({ path: "/admin/devices", fragment: `device-${device}` });

let expiry: ReturnType<typeof setTimeout> | undefined;

function read(now = Date.now()): Waiting | null {
    try {
        const stored = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<Waiting> | null;
        const secret = typeof stored?.secret === "string" ? stored.secret : undefined;
        const device = typeof stored?.device === "string" ? stored.device : undefined;
        if (!stored || (secret === undefined && device === undefined) || typeof stored.at !== "number") return null;
        if (now - stored.at > KEPT_MS) {
            sessionStorage.removeItem(KEY);
            return null;
        }
        return { secret, device, at: stored.at, askedToSignIn: stored.askedToSignIn === true };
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
    // A device's square, or a notification about a device. Every one of either leaves the address, whichever is kept
    const names = [PARAMETER, PAGE_PARAMETER];
    const isDevice = (part: string) => names.some((name) => part.startsWith(`${name}=`));
    const found = parts.filter(isDevice);
    if (found.length === 0) return;
    const rest = parts.filter((part) => !isDevice(part) && part !== "").join("&");
    history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.search + (rest ? `#${rest}` : "")
    );
    const valueOf = (name: string, form: RegExp) =>
        found
            .filter((part) => part.startsWith(`${name}=`))
            .map((part) => part.slice(name.length + 1))
            .find((value) => form.test(value));
    const secret = valueOf(PARAMETER, /^[A-Za-z0-9_-]{20,100}$/);
    const device = valueOf(PAGE_PARAMETER, DEVICE_ID);
    if (secret) write({ secret, at: now });
    else if (device) write({ device, at: now });
}

/** The page waiting to be opened, or null. */
export function pendingDeviceLink(): DevicePage | null {
    const waiting = read();
    if (!waiting) return null;
    if (waiting.secret !== undefined) return { path: "/admin/devices/link", fragment: `device=${waiting.secret}` };
    return ownDevicePage(waiting.device ?? "");
}

/** The device a tapped notification is about, from what the service worker posts to an open window. */
export function deviceOfTap(message: unknown): string | null {
    const { type, data } = (message ?? {}) as { type?: unknown; data?: { device?: unknown } };
    if (type !== "openDevice" || typeof data?.device !== "string" || !DEVICE_ID.test(data.device)) return null;
    return data.device;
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
