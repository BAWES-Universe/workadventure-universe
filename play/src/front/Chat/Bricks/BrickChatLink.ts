import { get } from "svelte/store";
import { APP_LINK, APP_NEW_LINK, appLinkId, appNewLinkKey, requestAppKey, requestAppPage } from "./Apps/AppLink";
import { APPS_LINK, openAppsPage } from "./Apps/OpenApps";
import { keyFormLinkId, KEY_FORM_LINK, openKeyFormSheet } from "./Apps/KeyFormLink";
import { openBrickChat } from "./BrickChat";
import { GOALS_LINK, openGoalsPage, openWakeMax, WAKE_MAX_LINK } from "./OpenGoals";
import { openUsagePage } from "./OpenUsage";
import { usageLinkRequest } from "./UsageLink";
import { loadMyBricks, myBricksStore } from "./MyBricksStore";

/**
 * A link to one of the person's own Bricks, inside a Brick's answer (game #1996): "Done. Recipe Brick is ready.
 * [Open its chat](#brick-chat=<id>), or find it in Chats any time." The Brick that made it writes the link; a tap
 * opens that chat here instead of following it.
 */
export const BRICK_CHAT_LINK = "#brick-chat=";

/**
 * "[Check the rest](#check-rest=<brick>)" under a Brick's line that it has not seen everything from a time it could not
 * watch an App (approved 27 Dec 2026): a tap says those words to that Brick for its owner, in its chat.
 */
export const CHECK_REST_LINK = "#check-rest=";
/** The only words such a tap can say (English and Arabic): a link that carries any other words sends nothing. */
const CHECK_REST_WORDS = ["Check the rest", "افحص الباقي"];
const checking = new Set<string>();

export async function checkTheRest(brickId: string, words: string): Promise<void> {
    if (!CHECK_REST_WORDS.includes(words) || checking.has(brickId)) return;
    // A second tap while the first is on its way sends nothing more
    checking.add(brickId);
    try {
        if (!isMine(brickId)) await loadMyBricks();
        if (!isMine(brickId)) return;
        const room = await openBrickChat(brickId);
        room?.sendMessage(words);
    } finally {
        checking.delete(brickId);
    }
}

/** The Brick a link points at, when it is such a link. */
export function brickChatLinkId(href: string | null | undefined): string | undefined {
    if (!href?.startsWith(BRICK_CHAT_LINK)) return undefined;
    const id = href.slice(BRICK_CHAT_LINK.length).trim();
    return id && /^[\w-]{1,64}$/.test(id) ? id : undefined;
}

/** Whether these words already carry the link to this Brick's chat. */
export function linksBrickChat(body: string | undefined, brickId: string): boolean {
    return (body ?? "").includes(`(${BRICK_CHAT_LINK}${brickId})`);
}

const isMine = (brickId: string) => (get(myBricksStore) ?? []).some((brick) => brick.id === brickId);

/**
 * Opens the chat of the Brick a tapped link points at. Only a Brick of the person's own opens: a link to anything
 * else, whoever wrote it, does nothing. A Brick made a moment ago may not be in the list yet, so the list is read
 * once more before giving up.
 */
export async function openBrickChatLink(brickId: string): Promise<void> {
    if (!isMine(brickId)) await loadMyBricks();
    if (isMine(brickId)) await openBrickChat(brickId);
}

/** On the list of messages: taps on a Brick chat link open that chat, and never leave the game. */
export function brickChatLinks(node: HTMLElement): { destroy: () => void } {
    const tap = (event: MouseEvent) => {
        const anchor = event.target instanceof Element ? event.target.closest("a") : null;
        const href = anchor?.getAttribute("href");
        if (href === APPS_LINK) {
            // "[Apps](#apps)" in a Brick's words (#2001): the Apps page opens here
            event.preventDefault();
            openAppsPage();
            return;
        }
        if (href?.startsWith(APP_NEW_LINK)) {
            // "[Connect Buffer](#app-new=buffer)" in the note that says an App they asked for is ready: its page opens here
            event.preventDefault();
            const key = appNewLinkKey(href);
            if (key) {
                requestAppKey(key);
                openAppsPage();
            }
            return;
        }
        if (href?.startsWith(APP_LINK)) {
            // "[Change the limit](#apps=<id>)" in the note a Brick leaves the owner (#2006): that App's page opens here.
            // A broken one is never followed either.
            event.preventDefault();
            const appId = appLinkId(href);
            if (appId) {
                requestAppPage(appId);
                openAppsPage();
            }
            return;
        }
        if (href === GOALS_LINK) {
            // "[Goals and tasks](#goals)" in a Brick's words after it set one (#2002): that page opens here
            event.preventDefault();
            openGoalsPage();
            return;
        }
        if (href?.startsWith(WAKE_MAX_LINK)) {
            // "[Change the most](#wake-max=<id>)" under the line that the day's most is used up. A broken one is never followed either
            event.preventDefault();
            const itemId = href.slice(WAKE_MAX_LINK.length);
            if (/^[\w-]{1,64}$/.test(itemId)) openWakeMax(itemId);
            return;
        }
        if (href?.startsWith(CHECK_REST_LINK)) {
            // Never followed, even a broken one
            event.preventDefault();
            const brickId = href.slice(CHECK_REST_LINK.length);
            if (/^[\w-]{1,64}$/.test(brickId))
                checkTheRest(brickId, anchor?.textContent?.trim() ?? "").catch((error) => console.error(error));
            return;
        }
        if (href?.startsWith(KEY_FORM_LINK)) {
            // "[Add your Example key](#key-form=<id>)": the safe form opens here. A broken one is never followed either.
            event.preventDefault();
            const formId = keyFormLinkId(href);
            if (formId) openKeyFormSheet(formId);
            return;
        }
        const usage = usageLinkRequest(href);
        if (usage) {
            // "[What it used](#usage=<task>)" (a Brick's answer after a paid task): Usage opens here on that receipt
            event.preventDefault();
            openUsagePage(usage);
            return;
        }
        if (!href?.startsWith(BRICK_CHAT_LINK)) return;
        const brickId = brickChatLinkId(href);
        // Such a link is never followed, even a broken one: it would open the game again in a new tab
        event.preventDefault();
        if (brickId) openBrickChatLink(brickId).catch((error) => console.error(error));
    };
    // A middle click would open the link in a new tab too; other buttons (a right click's menu) are left alone
    const middleTap = (event: MouseEvent) => {
        if (event.button === 1) tap(event);
    };
    node.addEventListener("click", tap);
    node.addEventListener("auxclick", middleTap);
    return {
        destroy() {
            node.removeEventListener("click", tap);
            node.removeEventListener("auxclick", middleTap);
        },
    };
}
