/**
 * "Add your own app" (game #2001, mock Part 13): the sheet where a person pastes an app's link. Nothing in here talks to a
 * server or reads a store, so every rule can be unit tested.
 *
 * Orbit's `/api/mcp/oauth-discover` says how the app signs in. When it finds the sign-in page, one button opens it. When it
 * finds nothing, the sheet asks "How does it sign in?" and the person picks: the app's sign-in page (OAuth), a key or token,
 * or no sign-in at all. Orbit's `POST /api/me/apps` takes exactly what a bot's own app takes, with the same checks, and keeps
 * the way in locked; no screen reads it back.
 */

/** How the person says the app signs in, when the check found nothing */
export type SignIn = "oauth" | "key" | "none";

/** How a key is sent. Orbit and the bot server know these two; a header of the app's own name comes with the keys work. */
export type SentAs = "bearer" | "api-key";

export interface Discovery {
    /** The app told us how it signs in: its sign-in page and where to get a token */
    discovered: boolean;
    /** The name the app's address gives it ("Zapier"), to fill the Name field */
    name: string | undefined;
    /** Who runs the sign-in page ("Zapier"), for "Signs in with Zapier" */
    signsInWith: string | undefined;
    authorizeUrl: string;
    tokenUrl: string;
    clientId: string;
    clientSecret: string;
    scopes: string;
    revocationUrl: string | undefined;
    /** Who the sign-in says it is: kept with it, so that Orbit can check the sign-in that comes back */
    issuer: string | undefined;
    /** Where the sign-in finishes, when that is another site than the sign-in page's: the person is told before signing in */
    elsewhere: string | undefined;
    /** "auto": Universe registered itself at the app, so one tap signs in. "manual": the person has to bring their own client. */
    registration: "auto" | "manual" | undefined;
}

/** How long the sheet waits for an app to say how it signs in before it asks the person instead */
export const DISCOVERY_DEADLINE_MS = 20_000;

export const NO_DISCOVERY: Discovery = {
    discovered: false,
    name: undefined,
    signsInWith: undefined,
    authorizeUrl: "",
    tokenUrl: "",
    clientId: "",
    clientSecret: "",
    scopes: "",
    revocationUrl: undefined,
    issuer: undefined,
    elsewhere: undefined,
    registration: undefined,
};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** What Orbit's check answered, read with care: anything that is not what was promised counts as "didn't say". */
export function parseDiscovery(answer: unknown): Discovery {
    if (typeof answer !== "object" || answer === null) return NO_DISCOVERY;
    const body = answer as Record<string, unknown>;
    if (body.discovered !== true) return NO_DISCOVERY;
    const authorizeUrl = text(body.authorizeUrl);
    const tokenUrl = text(body.tokenUrl);
    // A sign-in page with no way to take the code back cannot be used
    if (!authorizeUrl || !tokenUrl) return NO_DISCOVERY;
    const scopes = Array.isArray(body.scopesSupported)
        ? body.scopesSupported.filter((scope): scope is string => typeof scope === "string").join(" ")
        : "";
    return {
        discovered: true,
        name: text(body.name) || undefined,
        signsInWith: text(body.signsInWith) || undefined,
        authorizeUrl,
        tokenUrl,
        clientId: text(body.clientId),
        clientSecret: text(body.clientSecret),
        scopes,
        revocationUrl: text(body.revocationUrl) || undefined,
        issuer: text(body.issuer) || undefined,
        elsewhere: body.tokenElsewhere === true ? text(body.tokenHost) || undefined : undefined,
        registration: body.registrationStatus === "auto" ? "auto" : "manual",
    };
}

/** The tap on "Sign in with Zapier" works on its own only when Universe could register itself at the app */
export function signsInByItself(discovery: Discovery): boolean {
    return discovery.discovered && discovery.registration === "auto" && discovery.clientId !== "";
}

/** A link worth checking: a web address, with something after the slashes. Orbit is the one that refuses a private address. */
export function looksLikeLink(link: string): boolean {
    const trimmed = link.trim();
    if (!/^https?:\/\/[^\s/]+\S*$/i.test(trimmed)) return false;
    try {
        // A name with a dot in it, or an IPv6 address written in its brackets
        const host = new URL(trimmed).hostname;
        return host.includes(".") || host.startsWith("[");
    } catch {
        return false;
    }
}

/** A link that is sent without encryption */
export function isNotSecure(link: string): boolean {
    return /^http:\/\//i.test(link.trim());
}

/**
 * Where a link goes (its host and port, lower case), or "" when it is not a link. A key or header typed for one app is only for
 * that destination: when the link moves to another one, they are not carried over.
 */
export function destinationOf(link: string): string {
    if (!looksLikeLink(link)) return "";
    try {
        return new URL(link.trim()).host.toLowerCase();
    } catch {
        return "";
    }
}

/** Orbit refuses these as extra headers, because the way in is kept apart and locked */
const RESERVED_HEADERS = ["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key"];

export interface HeaderRow {
    /** Only to tell the rows apart on the sheet */
    id?: number;
    key: string;
    value: string;
}

/** The first extra header Orbit would refuse, or undefined when all are fine */
export function reservedHeader(rows: HeaderRow[]): string | undefined {
    return rows.map((row) => row.key.trim()).find((key) => RESERVED_HEADERS.includes(key.toLowerCase()));
}

/** Extra headers as Orbit takes them: a row with no name is left out */
export function headersBody(rows: HeaderRow[]): Record<string, string> | undefined {
    const filled = rows.filter((row) => row.key.trim());
    return filled.length > 0 ? Object.fromEntries(filled.map((row) => [row.key.trim(), row.value])) : undefined;
}

export interface OAuthFields {
    authorizeUrl: string;
    tokenUrl: string;
    clientId: string;
    clientSecret: string;
    scopes: string;
    revocationUrl?: string;
    issuer?: string;
}

/** Whether the person filled in what Universe needs to open the app's sign-in page */
export function oauthFieldsDone(fields: OAuthFields, registration: Discovery["registration"]): boolean {
    if (!fields.authorizeUrl.trim() || !fields.tokenUrl.trim()) return false;
    // When Universe registered itself the client is its own and the person has nothing to bring
    if (registration === "auto") return true;
    return fields.clientId.trim() !== "" && fields.clientSecret.trim() !== "";
}

/** The sign-in settings as Orbit keeps them, in the shape a bot's own app uses today */
export function oauthConfig(fields: OAuthFields): string {
    return JSON.stringify({
        authorizeUrl: fields.authorizeUrl.trim(),
        tokenUrl: fields.tokenUrl.trim(),
        clientId: fields.clientId.trim() || null,
        clientSecret: fields.clientSecret.trim() || null,
        scopes: fields.scopes.trim(),
        ...(fields.revocationUrl ? { revocationUrl: fields.revocationUrl } : {}),
        ...(fields.issuer ? { issuer: fields.issuer } : {}),
    });
}

export interface NewApp {
    name: string;
    serverUrl: string;
    authType: "none" | "bearer" | "api-key" | "oauth";
    authConfig?: string;
    headers?: Record<string, string>;
    /** Orbit answers a repeat of the same key with the app it first made, so a try that timed out is never made twice */
    requestKey?: string;
}

/** A fresh random key for one app being added (Orbit takes 1 to 200 characters) */
export function newRequestKey(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The body of `POST /api/me/apps` for each way in. The key goes straight to Orbit and nowhere else. */
export function newAppBody(input: {
    name: string;
    link: string;
    signIn: SignIn;
    sentAs: SentAs;
    key: string;
    oauth: OAuthFields;
    headers: HeaderRow[];
}): NewApp {
    const body: NewApp = { name: input.name.trim(), serverUrl: input.link.trim(), authType: "none" };
    if (input.signIn === "oauth") {
        body.authType = "oauth";
        body.authConfig = oauthConfig(input.oauth);
    } else if (input.signIn === "key") {
        body.authType = input.sentAs;
        body.authConfig = input.key.trim();
    }
    const headers = headersBody(input.headers);
    if (headers) body.headers = headers;
    return body;
}

/**
 * What the app can do, as Orbit lists it once the app is connected: a list of names. Anything else, or a list with nothing
 * in it, is `undefined`, and the sheet then says "Connected" without a count.
 */
export function parseThings(answer: unknown): string[] | undefined {
    if (typeof answer !== "object" || answer === null) return undefined;
    const things = (answer as { things?: unknown }).things;
    if (!Array.isArray(things)) return undefined;
    const names = things
        .map((thing) => (typeof thing === "string" ? thing : text((thing as { name?: unknown } | null)?.name)))
        .map((name) => name.trim())
        .filter(Boolean);
    return names.length > 0 ? names : undefined;
}

/** The id Orbit gave a new app, or undefined when the answer is not what was promised */
export function parseNewAppId(answer: unknown): string | undefined {
    const id = (answer as { id?: unknown } | null | undefined)?.id;
    return typeof id === "string" && id ? id : undefined;
}

/**
 * The word an App's own website says about it ("buffer" for https://www.buffer.com/pricing): the name a person would look for in
 * the Apps list. Only the part that names the site (the label before its ending, after any www, mcp or api), never a path.
 */
export function listedGuess(link: string): string {
    if (!looksLikeLink(link)) return "";
    let host: string;
    try {
        host = new URL(link.trim()).hostname.toLowerCase();
    } catch {
        return "";
    }
    const parts = host.split(".").filter(Boolean);
    if (parts.length < 2) return "";
    // example.co.uk: the label before a two-part ending
    const second = parts[parts.length - 2];
    const label =
        ["co", "com", "org", "net", "gov", "ac"].includes(second) &&
        parts[parts.length - 1].length === 2 &&
        parts.length >= 3
            ? parts[parts.length - 3]
            : second;
    return /^[a-z0-9][a-z0-9-]{1,40}$/.test(label) ? label : "";
}

/** What was typed with https:// put in front when no scheme was typed: "linear.app" is https://linear.app. */
export function withScheme(typed: string): string {
    const trimmed = typed.trim();
    return trimmed === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/**
 * A website or a link worth looking up: a web address whose name ends in two letters or more (or in an internationalized ending, which
 * an address writes as `xn--…`), with or without its scheme and its last dot.
 */
export function looksLikeAddress(typed: string): boolean {
    const address = withScheme(typed);
    if (!looksLikeLink(address) || /\s/.test(typed.trim())) return false;
    return /\.([a-z]{2,}|xn--[a-z0-9-]{2,})\.?$|^[\d.]+$|^\[[0-9a-f:.]+\]$/i.test(new URL(address).hostname);
}

/** What Orbit found for "App website or MCP link" (`POST /api/me/apps/find-link`). */
export type FoundApp =
    | {
          status: "found";
          serverUrl: string;
          auth: "signIn" | "key" | "none";
          name: string;
          logo: string | null;
          /** The link typed was used as it is */
          asGiven: boolean;
      }
    | { status: "unknown"; serverUrl: string }
    | { status: "not_found" }
    | { status: "refused"; reason: "private_address" | "not_an_address" };

/** Orbit's answer read with care; undefined when it is not one of the answers promised. */
export function parseFoundApp(answer: unknown): FoundApp | undefined {
    if (typeof answer !== "object" || answer === null) return undefined;
    const body = answer as Record<string, unknown>;
    const serverUrl = text(body.serverUrl);
    if (body.status === "not_found") return { status: "not_found" };
    if (body.status === "refused") {
        return { status: "refused", reason: body.reason === "private_address" ? "private_address" : "not_an_address" };
    }
    if (!looksLikeLink(serverUrl)) return undefined;
    if (body.status === "unknown") return { status: "unknown", serverUrl };
    const auth = body.auth;
    if (body.status !== "found" || (auth !== "signIn" && auth !== "key" && auth !== "none")) return undefined;
    return {
        status: "found",
        serverUrl,
        auth,
        name: text(body.name),
        logo: text(body.logo) || null,
        asGiven: body.foundBy === "given",
    };
}

/** An address as a person reads it: no scheme, no closing slash */
export function shownAddress(address: string): string {
    return address.replace(/^https:\/\//i, "").replace(/\/$/, "");
}
