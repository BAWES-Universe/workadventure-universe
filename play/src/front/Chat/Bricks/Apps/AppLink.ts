import { writable } from "svelte/store";
import type { Readable } from "svelte/store";

/**
 * The link a Brick's words carry to one of the owner's Apps (game #2006): after other people used up the day, the note in the
 * owner's own chat says `[Change the limit](#apps=<id>)`, and the App's page opens here on that App. Followed here, never
 * as an address. An id that is not the person's own opens a page that says it could not be read, nothing else.
 */
export const APP_LINK = "#apps=";

/** The App a link points at, when it is such a link. */
export function appLinkId(href: string | null | undefined): string | undefined {
    if (!href?.startsWith(APP_LINK)) return undefined;
    const id = href.slice(APP_LINK.length).trim();
    return id && /^[\w-]{1,64}$/.test(id) ? id : undefined;
}

const wanted = writable<string | undefined>(undefined);
/** The App whose page the Apps page should open when it sees this; it clears it once read. */
export const appPageStart: Readable<string | undefined> = { subscribe: wanted.subscribe };

export function takeAppPageStart(): void {
    wanted.set(undefined);
}

let wantedPageBrick: string | undefined;
/** Which Brick the App's page should show first, read once by that page ("See both" on a chat card). */
export function takeAppPageBrick(): string | undefined {
    const brickId = wantedPageBrick;
    wantedPageBrick = undefined;
    return brickId;
}

/** Asks the Apps page to open this App; the caller opens the Apps page itself (kept apart so this file stays light). */
export function requestAppPage(appId: string, brickId?: string): void {
    wantedPageBrick = brickId;
    wanted.set(appId);
}

/**
 * The link the "<App> is ready" note carries (an App the person asked for was set up): `[Connect Buffer](#app-new=buffer)`. It opens
 * the page that connects that App from Orbit's list, by its key. Followed here, never as an address.
 */
export const APP_NEW_LINK = "#app-new=";

export function appNewLinkKey(href: string | null | undefined): string | undefined {
    if (!href?.startsWith(APP_NEW_LINK)) return undefined;
    const key = href.slice(APP_NEW_LINK.length).trim();
    return key && /^[\w.-]{1,80}$/.test(key) ? key : undefined;
}

const wantedKey = writable<string | undefined>(undefined);
/** The App of Orbit's list whose page the Apps page should open when it sees this; it clears it once read. */
export const appKeyStart: Readable<string | undefined> = { subscribe: wantedKey.subscribe };

export function takeAppKeyStart(): void {
    wantedKey.set(undefined);
}

export function requestAppKey(key: string): void {
    wantedKey.set(key);
}

/** One of the person's Bricks and its grant of an App: where "What {brick} may do with {app}" on a card goes. */
export interface AppBrickTarget {
    botId: string;
    serverId: string;
}

const wantedBrick = writable<AppBrickTarget | undefined>(undefined);
/**
 * The Brick's screen of an App that the Apps page should open (game "Ask, Do, Ignore" for Bricks): the link on a card of an
 * App action. The Apps page finds the App that Brick uses it through, opens its page and the Brick's screen on it, then
 * clears this. A Brick the person's own Apps do not list (an App of a universe) leaves the Apps page open, nothing else.
 */
export const appBrickStart: Readable<AppBrickTarget | undefined> = { subscribe: wantedBrick.subscribe };

export function takeAppBrickStart(): void {
    wantedBrick.set(undefined);
}

export function requestAppBrick(target: AppBrickTarget): void {
    wantedBrick.set(target);
}
