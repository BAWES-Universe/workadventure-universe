import type { MyApp } from "./Apps";

/**
 * "Connect another" on the Apps page (game #2001): the apps a person can connect with one tap, from the two lists Orbit keeps
 * (`GET /api/me/apps/catalog`, apps that sign in on their own official page, and `GET /api/me/apps/ready-made`, which answers
 * 404 while that is not available and is then just empty). Nothing in here talks to a server or reads a store, so every rule
 * can be unit tested. Orbit never sends a link or how an app signs in, only its name, one line and whether it is connected.
 */

/** Which of Orbit's two lists an app is on: it decides which call connects it. */
export type ConnectKind = "listed" | "readyMade";

export interface Connectable {
    kind: ConnectKind;
    /** Orbit's key for it, the one Connect sends back */
    key: string;
    name: string;
    /** One line under the name ("Notes and docs"); the ready-made list has none */
    blurb: string;
    /** The person's own connection made from it, when they have one (it may not be signed in yet) */
    connectionId: string | null;
    /** The App needs no sign-in: connecting it opens no window, so a blocked pop-up can never stop it */
    noSignIn?: boolean;
    /** It takes the person's own key, asked on a sheet (Orbit's list) */
    needsKey?: boolean;
    /** Who makes it, when Orbit's list says */
    company?: string;
    /** Universe's key is used and a use is paid from their Instant Apps credit: the least a paid use costs, in millionths of a dollar */
    paidFromMicros?: number;
}

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

function readList(value: unknown, kind: ConnectKind): Connectable[] | undefined {
    if (!isRaw(value) || !Array.isArray(value.apps)) return undefined;
    const out: Connectable[] = [];
    for (const item of value.apps) {
        if (!isRaw(item)) return undefined;
        const key = text(item.key);
        const name = text(item.name);
        // One row that cannot be read makes the whole answer unreadable: a half list would hide an app that can be connected
        if (!key || !name) return undefined;
        const company = text(item.company);
        const from = isRaw(item.paid) ? item.paid.fromMicros : undefined;
        out.push({
            kind,
            key,
            name,
            blurb: text(item.blurb) ?? "",
            connectionId: text(item.connectionId) ?? null,
            ...(item.noSignIn === true ? { noSignIn: true } : {}),
            ...(item.needsKey === true ? { needsKey: true } : {}),
            ...(company ? { company } : {}),
            ...(typeof from === "number" && from > 0 ? { paidFromMicros: from } : {}),
        });
    }
    return out;
}

/** "$0.40", "$0.007", "$12": a price as Orbit holds it, in millionths of a dollar. */
export function dollars(micros: number): string {
    const [whole, cents = ""] = (micros / 1_000_000).toFixed(6).replace(/0+$/, "").split(".");
    return `$${whole}${cents ? `.${cents.padEnd(2, "0")}` : ""}`;
}

/** `/api/me/apps/catalog`: undefined when it is not that. */
export const parseCatalog = (value: unknown): Connectable[] | undefined => readList(value, "listed");

/** `/api/me/apps/ready-made`: undefined when it is not that. */
export const parseReadyMade = (value: unknown): Connectable[] | undefined => readList(value, "readyMade");

/**
 * An Instant App (credits and grants work): ready to use with nothing to connect, paid from the person's Instant Apps credit.
 * It has a name and one line, and no Connect: Orbit sends no price and no provider (`GET /api/me/apps/instant`, which answers
 * 404 while there are none and is then just empty).
 */
export interface InstantApp {
    key: string;
    name: string;
    blurb: string;
}

/** `/api/me/apps/instant`: undefined when it is not that. */
export function parseInstant(value: unknown): InstantApp[] | undefined {
    return readList(value, "listed")?.map(({ key, name, blurb }) => ({ key, name, blurb }));
}

/**
 * Whether an app of the person's belongs under "Connected": its sign-in is done (or ended, so Reconnect is what it needs), or
 * it is one they pasted a link for, which is always theirs to see. A listed or ready-made app they started and never finished
 * signing in to is not connected yet: it is under "Connect another" with its Connect.
 */
export const isConnectedApp = (app: MyApp): boolean => app.source === "link" || app.connected || app.reconnectRequired;

const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * What goes under "Connect another": the apps on either list the person has not finished connecting. One that is connected
 * lives under "Connected" (it is theirs, with the Bricks that use it); one whose sign-in was never finished, or ended, is
 * still here with its Connect, which starts the sign-in again for the same connection. A ready-made app that has the same
 * name as a listed one is shown once, as the listed one.
 */
export function toConnectAnother(all: Connectable[], mine: MyApp[]): Connectable[] {
    const finished = mine.filter(isConnectedApp);
    const doneIds = new Set(finished.map((app) => app.id));
    // An app the person pasted a link for does not hide an official app of the same name: it is another app
    const taken = new Set(finished.filter((app) => app.source !== "link").map((app) => nameKey(app.name)));
    const out: Connectable[] = [];
    for (const app of all) {
        if ((app.connectionId && doneIds.has(app.connectionId)) || taken.has(nameKey(app.name))) continue;
        taken.add(nameKey(app.name));
        out.push(app);
    }
    return out;
}

const norm = (value: string) => value.trim().toLowerCase();

/** Whether what the person typed in Search apps is in this name or line, whatever the case. Nothing typed matches all. */
export function matchesSearch(query: string, ...fields: string[]): boolean {
    const wanted = norm(query);
    return wanted === "" || fields.some((field) => norm(field).includes(wanted));
}

/**
 * The key of GitHub on both of Orbit's lists. Once Universe's own GitHub App is set up (game #2041), Orbit puts GitHub first on its own
 * list (`GET /api/me/apps/catalog`) and no longer starts a NEW ready-made GitHub connection: it answers 404 for that, and only an older one
 * is still signed in again that way.
 */
const GITHUB_KEY = "github";

/**
 * The App of Orbit's own list that a directory App is connected through instead, when there is one: GitHub, once Orbit lists its own
 * GitHub App. The directory still shows the provider's GitHub (its page, what it can do), but Connect on it must take the person to the
 * sign-in that works, the same one "Connect an App" opens. Undefined for every other App, and while Orbit's list has no GitHub (its own
 * GitHub App is not set up), so those connect as ready-made Apps, as before. An older ready-made GitHub connection is not decided here:
 * the caller keeps it on its own path.
 */
export function listedTwinOf(catalogue: readonly Connectable[] | undefined, key: string): Connectable | undefined {
    if (key !== GITHUB_KEY) return undefined;
    return catalogue?.find((app) => app.kind === "listed" && app.key === GITHUB_KEY);
}

/**
 * Whether Connect on a directory App has to wait for Orbit's own list to be read before it can start anything: the list was never read
 * (its read failed), the App is one Orbit may connect through an App of its own list instead (GitHub, see listedTwinOf), and the person has
 * no connection of it yet. Started then, a new ready-made GitHub connection is refused by Orbit once its own GitHub App is set up, and the
 * person would read that it failed, so the page says it could not check and offers to read the list again. A list read once is kept (a
 * later failed read changes nothing), an older connection is signed in again as before, and every other App connects as before.
 */
export function connectWaitsForList(listRead: boolean, key: string, connectionId: string | null | undefined): boolean {
    return !listRead && key === GITHUB_KEY && !connectionId;
}
