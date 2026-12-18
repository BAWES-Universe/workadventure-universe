import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { leaveChat } from "../../ChatBack";
import { bricksPageOpenStore, navChat } from "../../Stores/ChatStore";
import { appsGroupStart, appsSearchStart } from "./AppsSearch";
import { requestAppBrick, takeAppBrickStart, type AppBrickTarget } from "./AppLink";

/**
 * Opening the Apps page from somewhere else (game #2001): "Connect my apps" under a Brick's hello, the "Apps" link in the
 * line a Brick says after connecting an app, and "Another calendar" on its card. The page lives under the Bricks page, so
 * the chat is left for the list, the Bricks page opens, and it opens its Apps page when it sees the request.
 */

/** The link a Brick's words carry to the Apps page: "[Apps](#apps)". Followed here instead of leaving the game. */
export const APPS_LINK = "#apps";

const requested = writable(false);
/** True while a request to open the Apps page waits for the Bricks page to take it. */
export const appsPageRequest: Readable<boolean> = { subscribe: requested.subscribe };

/** The Bricks page calls this when it has opened the Apps page for a request. */
export function takeAppsPageRequest(): void {
    requested.set(false);
}

/**
 * Opens the Apps page. `search` starts it with a word in Search apps; `brick` opens one of the person's Bricks' screen for an
 * App (the link on a card of an App action). `group` starts it on one group of Apps ("search": the Search Apps list).
 */
export function openAppsPage(options: { search?: string; group?: string; brick?: AppBrickTarget } = {}): void {
    appsSearchStart.set(options.search?.trim() || undefined);
    appsGroupStart.set(options.group?.trim() || undefined);
    // A request without a Brick replaces one still waiting: the page opens as asked, not on an earlier card's Brick
    if (options.brick) requestAppBrick(options.brick);
    else takeAppBrickStart();
    leaveChat();
    navChat.switchToChat();
    bricksPageOpenStore.set(true);
    requested.set(true);
}
