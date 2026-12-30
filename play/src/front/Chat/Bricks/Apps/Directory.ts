/**
 * The Apps directory: every App there is, as Orbit sends it a page at a time (`/api/me/apps/directory`, `.../groups`,
 * `.../directory/:key`, `/api/me/apps/asks`). Nothing in here talks to a server or reads a store, so every rule can be unit
 * tested: reading the answers, the badge of a row, the groups, the key fields, and what a refusal says.
 */

/** How a person connects an App: one tap on its sign-in page, nothing at all, their own key, or a one-time setup first. */
export type ConnectType = "none" | "signIn" | "key" | "setup";

export interface DirectoryApp {
    key: string;
    name: string;
    /** One line under the name */
    blurb: string;
    groups: string[];
    connect: ConnectType;
    /** A path on Orbit (the game adds Orbit's address), or null: the first letter is drawn instead */
    logo: string | null;
    actions: number;
    /** The person's own connection to it, when they have one (it may not be signed in yet) */
    connectionId: string | null;
    /** The person asked for it to be set up */
    asked: boolean;
}

export interface DirectoryPage {
    total: number;
    apps: DirectoryApp[];
    nextCursor: string | null;
}

export interface DirectoryGroup {
    key: string;
    name: string;
    count: number;
}

export interface DirectoryGroups {
    total: number;
    groups: DirectoryGroup[];
    popular: DirectoryApp[];
}

export const HEADING_KEYS = ["looksUp", "makesNew", "changesThings", "deletesOrSends"] as const;
export type DirectoryHeading = (typeof HEADING_KEYS)[number];

export interface KeyField {
    name: string;
    label: string;
    secret: boolean;
    required: boolean;
    hint: string | null;
}

export interface DirectoryDetail extends DirectoryApp {
    description: string;
    /** How many actions are under each heading; null while Orbit has not read the list yet */
    actionsByHeading: Record<DirectoryHeading, number> | null;
    sampleActions: { name: string; heading: DirectoryHeading }[];
    /** Every action, when Orbit was asked for them all (`?actions=all`) and sent them; null otherwise */
    allActions: { name: string; heading: DirectoryHeading }[] | null;
    /** Orbit kept only the first of a very long list */
    allActionsCut: boolean;
    /** Only for an App that takes the person's own key; null while Orbit could not say */
    keyFields: KeyField[] | null;
    guideUrl: string | null;
    /** Set when new sign-ins go straight to the App's own sign-in: the address they go to, and whether it is https */
    ownSignIn: { host: string; secure: boolean } | null;
}

export interface Ask {
    key: string;
    name: string;
    readyAt: string | null;
}

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const count = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const CONNECTS: readonly string[] = ["none", "signIn", "key", "setup"];

/** An address on Orbit's logo route and nothing else: any other value is "no logo" (a letter is drawn). */
export const logoPath = (value: unknown): string | null =>
    typeof value === "string" && /^\/api\/me\/apps\/logo\/[^\s?#]+$/.test(value) ? value : null;

export function parseDirectoryApp(value: unknown): DirectoryApp | undefined {
    if (!isRaw(value)) return undefined;
    const key = text(value.key);
    const name = text(value.name);
    if (!key || !name || typeof value.connect !== "string" || !CONNECTS.includes(value.connect)) return undefined;
    return {
        key,
        name,
        blurb: text(value.blurb) ?? "",
        groups: Array.isArray(value.groups) ? value.groups.filter((one): one is string => typeof one === "string") : [],
        connect: value.connect as ConnectType,
        logo: logoPath(value.logo),
        actions: count(value.actions) ?? 0,
        connectionId: text(value.connectionId) ?? null,
        asked: value.asked === true,
    };
}

function apps(value: unknown): DirectoryApp[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out: DirectoryApp[] = [];
    for (const item of value) {
        const parsed = parseDirectoryApp(item);
        // A row that cannot be read makes the whole answer unreadable: a half list would hide an App
        if (!parsed) return undefined;
        out.push(parsed);
    }
    return out;
}

/** `GET /api/me/apps/directory`: undefined when it is not that. */
export function parseDirectoryPage(value: unknown): DirectoryPage | undefined {
    if (!isRaw(value)) return undefined;
    const list = apps(value.apps);
    const total = count(value.total);
    if (!list || total === undefined) return undefined;
    return { total, apps: list, nextCursor: text(value.nextCursor) ?? null };
}

/** `GET /api/me/apps/directory/groups`: undefined when it is not that. */
export function parseDirectoryGroups(value: unknown): DirectoryGroups | undefined {
    if (!isRaw(value) || !Array.isArray(value.groups)) return undefined;
    const total = count(value.total);
    const popular = apps(value.popular ?? []);
    if (total === undefined || !popular) return undefined;
    const groups: DirectoryGroup[] = [];
    for (const item of value.groups) {
        if (!isRaw(item)) return undefined;
        const key = text(item.key);
        const name = text(item.name);
        const size = count(item.count);
        if (!key || !name || size === undefined) return undefined;
        groups.push({ key, name, count: size });
    }
    return { total, groups, popular };
}

function keyField(value: unknown): KeyField | undefined {
    if (!isRaw(value)) return undefined;
    const name = text(value.name);
    if (!name) return undefined;
    return {
        name,
        label: text(value.label) ?? name,
        secret: value.secret !== false,
        required: value.required !== false,
        hint: text(value.hint) ?? null,
    };
}

/** A guide link is only ever a plain https address, opened in a new tab */
const guide = (value: unknown): string | null => {
    const url = text(value);
    return url && /^https:\/\/[^\s]+$/i.test(url) ? url : null;
};

/** An address that was not said to be secure is treated as not secure */
const ownSignIn = (value: unknown): DirectoryDetail["ownSignIn"] => {
    if (!isRaw(value)) return null;
    const host = text(value.host);
    return host ? { host, secure: value.secure === true } : null;
};

/** `GET /api/me/apps/directory/:key`: undefined when it is not that. */
export function parseDirectoryDetail(value: unknown): DirectoryDetail | undefined {
    const row = parseDirectoryApp(value);
    if (!row || !isRaw(value)) return undefined;
    let byHeading: DirectoryDetail["actionsByHeading"] = null;
    if (isRaw(value.actionsByHeading)) {
        const found = HEADING_KEYS.map((heading) => count((value.actionsByHeading as Raw)[heading]));
        if (found.every((one) => one !== undefined)) {
            byHeading = Object.fromEntries(HEADING_KEYS.map((heading, at) => [heading, found[at]])) as Record<
                DirectoryHeading,
                number
            >;
        }
    }
    const actionList = (list: unknown): DirectoryDetail["sampleActions"] => {
        const out: DirectoryDetail["sampleActions"] = [];
        if (!Array.isArray(list)) return out;
        for (const item of list) {
            if (!isRaw(item)) continue;
            const name = text(item.name);
            const heading = HEADING_KEYS.find((one) => one === item.heading);
            if (name && heading) out.push({ name, heading });
        }
        return out;
    };
    const sampleActions = actionList(value.sampleActions);
    // A missing or empty list is "not sent": the See all link stays hidden then
    const everyAction = Array.isArray(value.allActions) ? actionList(value.allActions) : [];
    let keyFields: KeyField[] | null = null;
    if (Array.isArray(value.keyFields)) {
        const fields = value.keyFields.map(keyField);
        // A field that cannot be read would leave the form without something the App needs: no form at all is the honest answer
        keyFields = fields.every((field) => field !== undefined) ? fields : null;
    }
    return {
        ...row,
        description: text(value.description) ?? row.blurb,
        actionsByHeading: byHeading,
        sampleActions,
        allActions: everyAction.length > 0 ? everyAction : null,
        allActionsCut: value.cut === true,
        keyFields,
        guideUrl: guide(value.guideUrl),
        ownSignIn: ownSignIn(value.ownSignIn),
    };
}

/** `GET /api/me/apps/asks`: undefined when it is not that. */
export function parseAsks(value: unknown): Ask[] | undefined {
    if (!isRaw(value) || !Array.isArray(value.asks)) return undefined;
    const out: Ask[] = [];
    for (const item of value.asks) {
        if (!isRaw(item)) return undefined;
        const key = text(item.key);
        const name = text(item.name);
        if (!key || !name) return undefined;
        const readyAt =
            typeof item.readyAt === "string" && !Number.isNaN(new Date(item.readyAt).getTime()) ? item.readyAt : null;
        out.push({ key, name, readyAt });
    }
    return out;
}

/**
 * What Orbit answers to "Ask for “acme crm”": the name was counted (`asked`), or the name is an App that is already on the list
 * (`asked: false` with its `key`), whose page opens instead. Any other answer that came with a success reads as counted.
 */
export type NameAsk = { asked: true } | { asked: false; key: string };

export function parseNameAsk(value: unknown): NameAsk {
    if (isRaw(value) && value.asked === false) {
        const key = text(value.key);
        if (key) return { asked: false, key };
    }
    return { asked: true };
}

/** The Apps the person asked for that are now ready (a super admin set them up): they are told on the Apps page. */
export const readyAsks = (asks: Ask[]): Ask[] => asks.filter((ask) => ask.readyAt !== null);

/** What the badge at the end of a row says. "connected" wins over everything; "asked" is a setup App the person asked for. */
export type Badge = "connected" | "signIn" | "key" | "none" | "setup" | "asked";

export function badgeOf(app: Pick<DirectoryApp, "connect" | "asked">, connected: boolean): Badge {
    if (connected) return "connected";
    if (app.connect === "setup") return app.asked ? "asked" : "setup";
    return app.connect;
}

/** Whether the person has this App connected: it has their connection and that connection is signed in. */
export function isConnectedRow(app: DirectoryApp, connectedIds: ReadonlySet<string>): boolean {
    return app.connectionId !== null && connectedIds.has(app.connectionId);
}

/** The chips over the list: All (with the total), Popular, then each group with its count. */
export interface Chip {
    /** "all", "popular" or a group key */
    key: string;
    name: string | null;
    count: number | null;
}

export function chipsOf(groups: DirectoryGroups | undefined): Chip[] {
    const out: Chip[] = [
        { key: "all", name: null, count: groups?.total ?? null },
        { key: "popular", name: null, count: null },
    ];
    for (const group of groups?.groups ?? []) out.push({ key: group.key, name: group.name, count: group.count });
    return out;
}

/** The count shown in a search field and on chips: "2,141". */
export const formatCount = (count: number, locale?: string): string => count.toLocaleString(locale ?? "en-US");

/** The first letter drawn when a logo is missing or does not load */
export const letterOf = (name: string): string => Array.from(name.trim())[0]?.toUpperCase() ?? "?";

const TINTS = [
    "#3b3650",
    "#4c35b5",
    "#0a66c2",
    "#1a73e8",
    "#0f9d58",
    "#b3423a",
    "#7a4b00",
    "#612bd3",
    "#006d77",
    "#8a2b6b",
];

/** A steady colour for a letter tile, from the name, so an App keeps its colour from one visit to the next */
export function tintOf(name: string): string {
    let hash = 0;
    for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return TINTS[hash % TINTS.length];
}

/** Whether a typed word asks for something: nothing but spaces is not a search. */
export const searchWord = (query: string): string => query.trim().replace(/\s+/g, " ").slice(0, 100);

/**
 * The key form's values: which required fields are still empty, by name. Secret and plain fields are alike here: a field that is
 * required must hold something other than spaces.
 */
export function missingFields(fields: readonly KeyField[], values: Readonly<Record<string, string>>): string[] {
    return fields
        .filter((field) => field.required && (values[field.name] ?? "").trim() === "")
        .map((field) => field.name);
}

/** What goes to Orbit: every field that has something in it, trimmed. Nothing is invented for an empty optional field. */
export function fieldsBody(
    fields: readonly KeyField[],
    values: Readonly<Record<string, string>>
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const field of fields) {
        const value = (values[field.name] ?? "").trim();
        if (value !== "") out[field.name] = value;
    }
    return out;
}

/**
 * No answer came from Orbit itself (a timeout, a dropped connection, a gateway's 502 or 504): it may still have saved what
 * was sent.
 */
export function answerLost(error: unknown): boolean {
    const status = (error as { status?: unknown } | null)?.status;
    return typeof status !== "number" || status === 502 || status === 504;
}

/** Why connecting an App with a key did not work, by what Orbit answered (the key itself is never in an answer). */
export type KeyProblem = "refused" | "missing" | "unavailable" | "setup" | "failed";

export function keyProblemOf(error: unknown): KeyProblem {
    // Nothing can be said about what was saved, so it is never said that nothing was
    if (answerLost(error)) return "unavailable";
    const status = (error as { status?: unknown } | null)?.status;
    switch (status) {
        case 422:
            return "refused";
        case 400:
            return "missing";
        case 503:
            return "unavailable";
        case 409:
            return "setup";
        default:
            return "failed";
    }
}

/** How the App's own "what it can do" counts read: only headings with something in them are counted out loud. */
export function totalActions(by: DirectoryDetail["actionsByHeading"]): number {
    return by ? HEADING_KEYS.reduce((sum, heading) => sum + by[heading], 0) : 0;
}
