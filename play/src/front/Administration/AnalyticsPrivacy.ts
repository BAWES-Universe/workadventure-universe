/**
 * What the game keeps out of PostHog. PostHog is told who somebody is by Orbit's own id for them and nothing else:
 * never an email, a name, or anything somebody typed. Orbit finds the person by that id (Users > the person's page).
 */

const EMAIL = /[^\s@/?#]+@[^\s@/?#]+\.[^\s@/?#]+/g;
/** Properties PostHog adds itself that hold a page address. */
const ADDRESS_PROPERTIES = [
    "$current_url",
    "$referrer",
    "$initial_current_url",
    "$initial_referrer",
    // Where a click on a link to another site went (autocapture): it can carry an invitation token
    "$external_click_url",
];
/** A value that is a web address by itself (not a sentence that holds one). */
const WEB_ADDRESS = /^https?:\/\/\S+$/i;
/** Drop the whole App address, including file paths and private passes. A replay can also contain the panel's DOM ids. */
const APP_ADDRESS = /(?:^|[\\/('"\s]|%(?:25)*2f)(?:artifacts|a|af)(?:[\\/]|%(?:25)*2f)[a-z0-9%_-]{36}/i;
/**
 * A room's own path: up to three names after @, or a map file after _ or ~. People choose those names, so a world can be
 * called "a" beside a long room name. Only plain names count, up to the query or hash: anything else is read whole.
 */
const ROOM_PATH =
    /^(?:https?:\/\/[a-z0-9.:[\]-]+)?\/?(?:@(?:\/[a-z0-9_.-]+){1,3}|(?:_\/[a-z0-9_-]+|~)(?:\/[a-z0-9_.-]+)+\.(?:tmj|json|wam))\/?(?=[?#]|$)/i;
/** A private pass (/af/<pass>, 43 characters) or a file served on one (/af/<id>/<version>/...): never part of a room's name. */
const PASS_ADDRESS = /\/af\/(?:[a-z0-9_-]{43}|[a-z0-9_-]{36,}\/\d+\/)/i;
const APP_ELEMENT = /artifact-(?:open-scope|confirm-title|preview-hint)-[0-9a-f-]{36}/i;
const APP_KEY = /^(?:attr__)?(?:data[-_])?(?:artifact[-_]?id|render[-_]?token)$/i;

/** Whether a value holds an App address. A room's own path is not one; what follows it (query, hash) is still read. */
function holdsAppAddress(value: string): boolean {
    return APP_ADDRESS.test(PASS_ADDRESS.test(value) ? value : value.replace(ROOM_PATH, ""));
}

/** Attributes of a clicked element that hold an address; autocapture sends them in the element list and chain. */
const ELEMENT_ADDRESS_ATTRIBUTES = ["attr__href", "href", "attr__src", "src", "attr__action", "action"];
/** How deep a property may nest before the rest is dropped (a safeguard, no event is this deep). */
const MAX_DEPTH = 6;
/**
 * The session replay's recording (rrweb snapshots of the page). It nests far deeper than any other event, so it is cleaned
 * by its own walk (see cleanReplay), not by the depth-limited one the other properties get. The recorder masks text and inputs
 * as asterisks, but not the attributes of an element (a link's address, a data attribute): those are cleaned there.
 */
const REPLAY_PAYLOAD = "$snapshot_data";
/** The most values a recording is walked through; a larger one is not sent (it is dropped, never sent unchecked). */
const REPLAY_MAX_VALUES = 500_000;
/** Attributes of a page's element that hold an address (relative ones too): their query and hash are cut. */
const REPLAY_ADDRESS_KEYS =
    /^(?:attr__)?(?:href|src|action|poster|formaction|xlink:href|data-href|data-src|data-url)$/i;
/** An attribute whose name says it holds a secret: its value is never sent. */
const REPLAY_SECRET_KEYS = /token|invit|secret|passw|auth|credential|session|cookie|code|api[-_]?key|bearer/i;
/** Who an event is from. These are never edited: an edited id would merge different people into one. */
const IDENTITY_PROPERTIES = ["distinct_id", "$user_id", "$anon_distinct_id"];
/** Properties that must never leave the browser, whatever put them there. */
const FORBIDDEN_PROPERTIES = ["email", "$email", "uuid"];

/**
 * An address without its query and hash: those carry sign-in codes, invitation tokens and chat room ids. The room's
 * path stays, since which room people use is what the numbers are about. Anything that is not an address is
 * returned as it was.
 */
export function withoutQueryOrHash(address: string): string {
    if (holdsAppAddress(address)) return "[app]";
    try {
        const url = new URL(address);
        // An email in the path (/invite/sara@example.com, or /invite/sara%40example.com) is blanked too: the path stays, the email does not
        return `${url.origin}${emailFreePath(url.pathname)}`.replace(EMAIL, "[email]");
    } catch {
        return address;
    }
}

/** Whether a piece of a path holds an email, also when it is percent-encoded (once, or again on top of that). */
function segmentHoldsEmail(segment: string): boolean {
    let seen = segment;
    for (let round = 0; round < 4; round++) {
        if (new RegExp(EMAIL.source).test(seen)) return true;
        let decoded: string;
        try {
            decoded = decodeURIComponent(seen);
        } catch {
            // A malformed escape: what can be read of it is read (the rest of the piece stays as it is)
            decoded = seen.replace(/%([0-9a-f]{2})/gi, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        }
        if (decoded === seen) return false;
        seen = decoded;
    }
    // What the last round gave is read too; and a piece still encoded after the rounds is not read any further, and not trusted
    return new RegExp(EMAIL.source).test(seen) || /%[0-9a-f]{2}/i.test(seen);
}

/** A path with every piece that holds an email (also encoded) replaced by [email], and the rest as it was. */
function emailFreePath(path: string): string {
    return path
        .split("/")
        .map((segment) => (segmentHoldsEmail(segment) ? "[email]" : segment))
        .join("/");
}

/**
 * Whether an id can go to PostHog: Orbit's id for the person, which is a plain id. An email is not one (the game's own
 * `uuid` is the person's email once they sign in), so it is never sent.
 */
export function isSafeAnalyticsId(id: string | null | undefined): id is string {
    return typeof id === "string" && id.length > 0 && !id.includes("@");
}

/** An autocapture element chain, with the addresses its elements carry (href, src, action) taken out. */
function chainWithoutAddresses(chain: string): string {
    return chain.replace(/attr__(?:href|src|action)="(?:[^"\\]|\\.)*"/g, "");
}

function redact(properties: Record<string, unknown> | undefined, depth = 0): void {
    if (!properties) return;
    for (const key of FORBIDDEN_PROPERTIES) delete properties[key];
    for (const [key, value] of Object.entries(properties)) {
        if (key === REPLAY_PAYLOAD) {
            // Cleaned by its own walk; a recording too large to be walked is not sent
            if (!cleanReplay(value)) delete properties[key];
            continue;
        }
        if (IDENTITY_PROPERTIES.includes(key)) continue;
        if (APP_KEY.test(key) || (typeof value === "string" && APP_ELEMENT.test(value))) {
            delete properties[key];
            continue;
        }
        // Any property that holds an address, not only the ones listed: PostHog adds more ($session_entry_url, ...)
        if (
            typeof value === "string" &&
            (ADDRESS_PROPERTIES.includes(key) || WEB_ADDRESS.test(value) || holdsAppAddress(value))
        ) {
            properties[key] = withoutQueryOrHash(value);
        } else if (typeof value === "string" && key === "$elements_chain") {
            properties[key] = chainWithoutAddresses(value).replace(EMAIL, "[email]");
        } else if (typeof value === "string" && value.includes("@")) {
            properties[key] = value.replace(EMAIL, "[email]");
        } else if (Array.isArray(value)) {
            if (depth >= MAX_DEPTH) {
                delete properties[key];
                continue;
            }
            redactList(value, depth + 1);
        } else if (value !== null && typeof value === "object") {
            // $set, $set_once and any other nested properties get the same rules as the top level
            if (depth >= MAX_DEPTH) {
                delete properties[key];
                continue;
            }
            redact(value as Record<string, unknown>, depth + 1);
        }
    }
}

/** An attribute that holds a list of addresses with a size each ("a.png 1x, b.png 2x"). */
const REPLAY_SRCSET_KEYS = /^(?:attr__)?(?:data-)?(?:image)?srcset$/i;
/**
 * An address inside a style or a stylesheet's text: url(...), with or without quotes. A backslash escapes the next character in CSS,
 * so an escaped bracket or quote ("a\)b.png?token=x") belongs to the address and does not end it.
 */
const CSS_URL = /url\(\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|((?:\\[\s\S]|[^)\\])*?))\s*\)/gi;

/** One address of a replay, without its query and hash (absolute or relative), and without an email in its path. A data: address holds no address and stays. */
function cleanReplayAddress(address: string): string {
    const bare = address.trim();
    if (bare === "" || /^data:/i.test(bare)) return address;
    if (WEB_ADDRESS.test(bare)) return withoutQueryOrHash(bare);
    return emailFreePath(bare.replace(/[?#].*$/s, ""));
}

/**
 * A srcset, each address cleaned and each size kept. Split as the HTML rule does: an address runs to the next whitespace, so a comma inside it
 * ("?t=1,secret") belongs to it, and only a comma that ends an address (or ends a size, outside brackets) separates two.
 */
function cleanSrcset(value: string): string {
    const kept: string[] = [];
    const length = value.length;
    let at = 0;
    while (at < length) {
        while (at < length && (value[at] === "," || /\s/.test(value[at]))) at++;
        if (at >= length) break;
        const start = at;
        while (at < length && !/\s/.test(value[at])) at++;
        let address = value.slice(start, at);
        let size = "";
        if (address.endsWith(",")) {
            address = address.replace(/,+$/, "");
        } else {
            const sizeStart = at;
            let depth = 0;
            while (at < length) {
                const letter = value[at];
                if (letter === "(") depth++;
                else if (letter === ")" && depth > 0) depth--;
                else if (letter === "," && depth === 0) break;
                at++;
            }
            size = value.slice(sizeStart, at).trim();
        }
        kept.push(size ? `${cleanReplayAddress(address)} ${size}` : cleanReplayAddress(address));
    }
    return kept.join(", ");
}

/** A value of a replay recording, cleaned: an address without its query and hash, no email, no secret-named attribute's value. */
function cleanReplayValue(key: string, value: string): string {
    if (APP_KEY.test(key) || APP_ELEMENT.test(value) || holdsAppAddress(value)) return "[app]";
    if (REPLAY_SECRET_KEYS.test(key) && !/^\*+$/.test(value)) return "[removed]";
    let cleaned = value;
    if (WEB_ADDRESS.test(cleaned)) cleaned = withoutQueryOrHash(cleaned);
    // A relative address (/invite/sara%40example.test?token=x): its query and hash are cut, and an email in its path goes, encoded or not
    else if (REPLAY_ADDRESS_KEYS.test(key)) cleaned = emailFreePath(cleaned.replace(/[?#].*$/s, ""));
    // A list of addresses (srcset): each one is cleaned, its size stays
    else if (REPLAY_SRCSET_KEYS.test(key)) cleaned = cleanSrcset(cleaned);
    // A style or a stylesheet's text (also rrweb's inlined one) names its images in url(...): their query and hash are cut as well
    if (/url\(/i.test(cleaned))
        cleaned = cleaned.replace(
            CSS_URL,
            (_all, double: string | undefined, single: string | undefined, bare: string | undefined) =>
                double !== undefined
                    ? `url("${cleanReplayAddress(double)}")`
                    : single !== undefined
                    ? `url('${cleanReplayAddress(single)}')`
                    : `url(${cleanReplayAddress(bare ?? "")})`
        );
    return cleaned.replace(EMAIL, "[email]");
}

/**
 * Cleans a session replay's recording in place, however deep it nests (a walk with no recursion). False when it holds more
 * than REPLAY_MAX_VALUES values: it could not be checked whole, so the caller does not send it.
 */
function cleanReplay(recording: unknown): boolean {
    const stack: unknown[] = [recording];
    let values = 0;
    while (stack.length > 0) {
        const current = stack.pop();
        if (current === null || typeof current !== "object") continue;
        if (Array.isArray(current)) {
            for (let index = 0; index < current.length; index++) {
                if (++values > REPLAY_MAX_VALUES) return false;
                const item: unknown = current[index];
                if (typeof item === "string") current[index] = cleanReplayValue("", item);
                else stack.push(item);
            }
            continue;
        }
        const record = current as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (++values > REPLAY_MAX_VALUES) return false;
            const item = record[key];
            if (typeof item === "string") record[key] = cleanReplayValue(key, item);
            else stack.push(item);
        }
    }
    return true;
}

function redactList(list: unknown[], depth: number): void {
    list.forEach((item, index) => {
        if (typeof item === "string") {
            if (APP_ELEMENT.test(item)) list[index] = "[app]";
            else if (WEB_ADDRESS.test(item) || holdsAppAddress(item)) list[index] = withoutQueryOrHash(item);
            else if (item.includes("@")) list[index] = item.replace(EMAIL, "[email]");
        } else if (Array.isArray(item)) {
            redactList(item, depth + 1);
        } else if (item !== null && typeof item === "object") {
            const element = item as Record<string, unknown>;
            // The elements of a click (autocapture): an element's address attributes are never sent
            for (const attribute of ELEMENT_ADDRESS_ATTRIBUTES) delete element[attribute];
            redact(element, depth + 1);
        }
    });
}

/**
 * Whether PostHog knows this browser by an email: earlier versions of the game identified people by their email, and
 * PostHog keeps that id in the browser. Such a browser starts again as an anonymous one (see AnalyticsClient).
 */
export function isEmailIdentity(distinctId: string | null | undefined): boolean {
    return typeof distinctId === "string" && distinctId.includes("@");
}

export const READY_EVENT = "wa_ready_to_play";
export const LOAD_STAGES = ["html", "main", "connection", "scripts", "avatar", "map", "chat", "ready"] as const;
export type LoadStage = (typeof LOAD_STAGES)[number];
export type LoadProperties = Partial<Record<`${LoadStage}Ms` | "transferBytes", number>> & {
    account: "guest" | "signed_in";
    device: "touch" | "other";
    cache: "cache" | "network" | "mixed" | "unknown";
    release: string;
};

/** build-universe-images.yml bakes a version or branch@shortSHA. Only the SHA of a preview is public here. */
function loadRelease(version: unknown): string {
    if (typeof version !== "string") return "unknown";
    if (/^v?\d+\.\d+\.\d+$/.test(version)) return version;
    return /^(?:[\w.-]+@)?([a-f0-9]{7})$/i.exec(version)?.[1] ?? "unknown";
}

/** At capture and again after the SDK has added page, session, campaign and person fields. */
export function loadProperties(values: Record<string, unknown>): Partial<LoadProperties> {
    const clean: Partial<LoadProperties> = { release: loadRelease(values.release) };
    const { account, device, cache } = values;
    if (account === "guest" || account === "signed_in") clean.account = account;
    if (device === "touch" || device === "other") clean.device = device;
    if (cache === "cache" || cache === "network" || cache === "mixed" || cache === "unknown") clean.cache = cache;
    const numbers = [...LOAD_STAGES.map((stage) => `${stage}Ms` as const), "transferBytes"] as const;
    for (const key of numbers) {
        const value = values[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) clean[key] = Math.round(value);
    }
    return clean;
}

/** Last check on every event before it leaves the browser (PostHog's before_send). */
export function keepPrivate<
    T extends {
        event?: string;
        uuid?: string;
        timestamp?: unknown;
        properties?: Record<string, unknown>;
        $set?: unknown;
        $set_once?: unknown;
    }
>(event: T | null, projectToken?: string): T | null {
    if (!event) return event;
    // An event from an email id is not sent at all (not edited: the same edit for everyone would merge them).
    if (IDENTITY_PROPERTIES.some((key) => isEmailIdentity(event.properties?.[key] as string | undefined))) return null;
    if (event.event === READY_EVENT) {
        if (!event.properties || !projectToken || typeof event.uuid !== "string") return null;
        if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(event.uuid)) return null;
        // The SDK needs the project token and a distinct_id. Use its one-event UUID, never an account or device.
        event.properties = {
            ...loadProperties(event.properties),
            token: projectToken,
            distinct_id: event.uuid,
            $process_person_profile: false,
            $geoip_disable: true,
        };
        for (const key of Object.keys(event)) {
            if (key === "timestamp" && event.timestamp instanceof Date) continue;
            if (key !== "event" && key !== "uuid" && key !== "properties") Reflect.deleteProperty(event, key);
        }
        return event;
    }
    redact(event.properties);
    redact(event.$set as Record<string, unknown> | undefined);
    redact(event.$set_once as Record<string, unknown> | undefined);
    return event;
}

/** A network request the session replay saw, with its address cleaned and no headers or bodies. */
export function maskedNetworkRequest<T extends { name?: string }>(request: T): T {
    return {
        ...request,
        name: request.name === undefined ? request.name : withoutQueryOrHash(request.name),
        requestHeaders: undefined,
        requestBody: undefined,
        responseHeaders: undefined,
        responseBody: undefined,
    };
}

/**
 * The address of the page the session replay saw (PostHog's `maskNetworkRequestFn` also cleans the page addresses in a
 * replay), without its query or hash: the hash carries chat room ids and the query sign-in codes.
 */
export function maskedReplayAddress<T extends { url?: string }>(request: T): T {
    return { ...request, url: request.url === undefined ? request.url : withoutQueryOrHash(request.url) };
}

/**
 * The class that keeps what sits under it out of session recordings: the recorder replaces the box with an empty one of the same size, whatever is
 * inside (a canvas, a picture, a copy of one). The computer screen of a Brick carries it, and the recorder is told the same name.
 */
export const KEEP_OUT_OF_RECORDINGS = "ph-no-capture";
