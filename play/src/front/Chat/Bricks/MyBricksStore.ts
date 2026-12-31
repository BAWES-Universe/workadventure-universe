import { derived, get, readable, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { localUserStore } from "../../Connection/LocalUserStore";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../Stores/MenuStore";
import type { BrickChange } from "../../external-modules/bots/types";
import type { ChatPerson } from "../Stores/ChatPeopleStore";
import {
    brickChatId,
    parseBrickCard,
    parseBrickCards,
    parseDeletedBricks,
    parseUndoDays,
    type BrickCard,
    type DeletedBrickCard,
} from "./Brick";
import { brickPicture } from "./BrickLookPicture";
import { newBricksLimitOf } from "./NewBrick";
import { NO_TEAM, parseTeamLists, type FormerBrick, type SharedBrickCard, type TeamLists } from "./Team/Team";
import { parseUsedTemplate, type UsedTemplate } from "./Templates/Template";

export { brickPicture };

/**
 * The Bricks a team shares (step 1), from the same list: those others share with the person, the invitations waiting for
 * them, the ones they were in, and how many people are in their own.
 */
const team = writable<TeamLists>(NO_TEAM);
export const myTeamBricksStore: Readable<TeamLists> = { subscribe: team.subscribe };

/**
 * The signed-in person's own Bricks (game #1995), as Orbit lists them: the one everyone gets, then the ones they made.
 * Undefined until Orbit answered once. Guests have none (their Brick is its own thing, #1997), so nothing is asked for
 * them.
 */
const bricks = writable<BrickCard[] | undefined>(undefined);
export const myBricksStore: Readable<BrickCard[] | undefined> = { subscribe: bricks.subscribe };

/** True once the first read has ended, whether Orbit answered or not: what waits for the Bricks can go on. */
const settled = writable(false);
export const myBricksSettled: Readable<boolean> = { subscribe: settled.subscribe };

/** The Bricks the person deleted that can still be brought back (#1996), the one gone soonest first. */
const deleted = writable<DeletedBrickCard[]>([]);
export const myDeletedBricksStore: Readable<DeletedBrickCard[]> = { subscribe: deleted.subscribe };

/** How many days a deleted Brick waits, as Orbit last said. Undefined until it did: the page then names no day. */
const undoDays = writable<number | undefined>(undefined);
export const brickUndoDays: Readable<number | undefined> = { subscribe: undoDays.subscribe };

/** True when the last read could not list the Bricks they made: the page says so, with Try again, instead of "none". */
const listFailed = writable(false);
export const myBricksListFailed: Readable<boolean> = { subscribe: listFailed.subscribe };

let loading: Promise<void> | undefined;
// Whether the last read of this sign-in ended with nothing read at all: it throws (and is only told in the console), so the
// list's own "failed" flag does not say it
// (or every try was set aside because changes kept coming: nothing was applied, so it is not "read" either)
let lastReadThrew = false;
// Counts sign-outs: a read or a change that was asked for before the person signed out changes nothing when it ends.
let generation = 0;
// Counts changes made here (a switch, a save, a new Brick, a delete, an Undo): a list Orbit read before one of them is
// older than what the page shows, so it is read again rather than put back over it.
let changes = 0;
/** How many times a read is tried when changes keep coming meanwhile; then what the page shows stays. */
const READS_WHILE_CHANGING = 3;
// Switches Orbit has not answered yet: the page already shows them, and a list read meanwhile may not have them yet.
let switching = 0;

/** True when a list was read and applied (or what the page shows was kept on purpose); false when every try was set aside. */
async function load(asked: number, read = 1): Promise<boolean> {
    const seen = changes;
    // Orbit makes the Brick everyone gets the first time this account asks, and never again: asking is safe from
    // every device, as often as the chat opens. An account whose owner deleted it gets none.
    let ownFailed = false;
    const own = (await botApiService.ensureMyBrick().catch(() => {
        ownFailed = true;
        return null;
    })) as { brick?: unknown } | null;
    const first = parseBrickCard(own?.brick);
    // The Bricks they made come with the list; when it can't be read, the one everyone gets still shows.
    const list = await botApiService.listMyBricks().catch(() => undefined);
    if (asked !== generation) return true;
    if (seen !== changes || switching > 0) {
        // Changes kept coming: nothing of this read was applied, and after the last try it is not "read" (the caller asks again)
        return read < READS_WHILE_CHANGING ? load(asked, read + 1) : false;
    }
    refreshMyChatId();
    const known = get(bricks);
    // Orbit could not be asked for the Brick everyone gets: the read failed. What was known stays, and the page says
    // the read failed, with Try again, rather than show the Bricks as freshly read.
    if (ownFailed) {
        // The shared Bricks come with the list alone, so a list that was read says how they are now
        if (list !== undefined) team.set(parseTeamLists(list));
        if (known === undefined) {
            // A list that came with Bricks still shows them, with the failed line and Try again. An empty or unread
            // one does not: it could say "You have no Brick" to someone whose Brick could not be made just now.
            const listed = list === undefined ? [] : parseBrickCards(list);
            if (listed.length === 0) throw new Error("Could not read the Brick everyone gets");
            bricks.set(listed);
            deleted.set(parseDeletedBricks(list));
            undoDays.set(parseUndoDays(list));
        }
        listFailed.set(true);
        return true;
    }
    if (list !== undefined) {
        bricks.set(parseBrickCards(list));
        team.set(parseTeamLists(list));
        deleted.set(parseDeletedBricks(list));
        undoDays.set(parseUndoDays(list));
        listFailed.set(false);
        return true;
    }
    // What was already known stays: a list that could not be read again does not take Bricks out of Chats
    if (known === undefined && !first) throw new Error("Could not list the Bricks");
    if (known === undefined) bricks.set(first ? [first] : []);
    else if (first && !known.some((brick) => brick.id === first.id)) bricks.set([first, ...known]);
    listFailed.set(true);
    return true;
}

/** A change made here: a list read before it is not put back over it. */
function changed(): void {
    changes++;
}

/**
 * Reads the person's Bricks from Orbit. One request at a time; a failure leaves what was known and is tried again the
 * next time the chat list or the Bricks page opens. Resolves either way.
 */
export function loadMyBricks(): Promise<void> {
    if (!get(userIsConnected)) return Promise.resolve();
    if (!loading) {
        const asked = generation;
        const run: Promise<void> = load(asked)
            .then((applied) => {
                if (asked === generation) lastReadThrew = !applied;
            })
            .catch((error: unknown) => {
                if (asked !== generation) return;
                // Nothing was read (the Brick everyone gets could not be made, the list could not be had, and nothing was known)
                lastReadThrew = true;
                console.warn("Could not read your Bricks", error);
            })
            .finally(() => {
                if (loading === run) loading = undefined;
                if (asked === generation) settled.set(true);
            });
        loading = run;
    }
    return loading;
}

/**
 * A read that starts after the one in progress ends: a Brick was made while that one was out, so what it brings may not have the
 * Brick. True when this read listed the Bricks; false when it could not (the caller may ask again).
 */
export async function loadMyBricksAfterPending(): Promise<boolean> {
    if (!get(userIsConnected)) return true;
    const pending = loading;
    if (pending) await pending;
    await loadMyBricks();
    return !lastReadThrew && !get(listFailed);
}

/**
 * Turns one of the person's Bricks on or off. The switch moves at once and goes back when Orbit refuses.
 * A Brick that is off stays in Chats and keeps its chat; it says it is resting instead of answering.
 */
export async function setMyBrickEnabled(brickId: string, enabled: boolean): Promise<boolean> {
    const asked = generation;
    const before = get(bricks);
    const put = (change: (brick: BrickCard) => BrickCard) => {
        changed();
        bricks.update((list) => list?.map((brick) => (brick.id === brickId ? change(brick) : brick)));
    };
    put((brick) => ({ ...brick, enabled }));
    switching++;
    try {
        const saved = parseBrickCard(
            ((await botApiService.setBrickEnabled(brickId, enabled)) as { brick?: unknown })?.brick
        );
        // Signed out meanwhile: what Orbit said belongs to the person before, and goes nowhere
        if (asked !== generation) return false;
        // Orbit's card when it sent one; otherwise the switch stays where it was put, over any list read meanwhile
        put(saved ? () => saved : (brick) => ({ ...brick, enabled }));
        return true;
    } catch (error) {
        console.warn("Could not turn a Brick on or off", error);
        if (asked !== generation) return false;
        const was = before?.find((brick) => brick.id === brickId);
        if (was) put((brick) => ({ ...brick, enabled: was.enabled }));
        return false;
    } finally {
        // A sign-out meanwhile started the count again for whoever is here now
        if (asked === generation) switching--;
    }
}

/**
 * Saves a change from a Brick's own page (#1996): its name, line, Personality or switch. Its card in the list and in
 * Chats follows at once when Orbit saved it, and the bot server reads the Brick again now. False when it was not saved.
 */
export async function changeMyBrick(brickId: string, change: BrickChange): Promise<boolean> {
    const asked = generation;
    try {
        const saved = parseBrickCard(
            ((await botApiService.changeMyBrick(brickId, change)) as { brick?: unknown })?.brick
        );
        tellBrickChanged(brickId);
        if (asked !== generation) return false;
        changed();
        if (saved) bricks.update((list) => list?.map((brick) => (brick.id === brickId ? saved : brick)));
        return true;
    } catch (error) {
        console.warn("Could not save a change to a Brick", error);
        return false;
    }
}

/**
 * Makes another Brick (#1996): New Brick on the Bricks page. It is in the list, and so in Chats, as soon as Orbit made
 * it. Undefined when Orbit refused or could not be reached: nothing was made. With a `requestKey`, a tap tried again after a
 * dropped connection gives back the first Brick and not a second one. When they have made too many new Bricks this hour,
 * `onLimit` hears when they can make another (Orbit's `retryAt`, undefined when it did not say) and nothing was made.
 */
export async function makeMyBrick(
    name: string,
    look: string,
    options: { requestKey?: string; onLimit?: (retryAt: string | undefined) => void } = {}
): Promise<BrickCard | undefined> {
    const asked = generation;
    try {
        const made = parseBrickCard(
            (
                (await botApiService.makeMyBrick({
                    name,
                    characterTextureId: look,
                    ...(options.requestKey ? { requestKey: options.requestKey } : {}),
                })) as { brick?: unknown }
            )?.brick
        );
        if (!made || asked !== generation) return undefined;
        changed();
        bricks.update((list) => [...(list ?? []).filter((brick) => brick.id !== made.id), made]);
        return made;
    } catch (error) {
        const limit = newBricksLimitOf(error);
        if (limit) {
            // The answer of an account the person has since left is not theirs to be told about (same check as the success path)
            if (asked === generation) options.onLimit?.(limit.retryAt);
            return undefined;
        }
        console.warn("Could not make a Brick", error);
        return undefined;
    }
}

/**
 * Makes a Brick from a template (#2008): "Create Brick" on a template's look. It is a new Brick with its own name and
 * identity, in the list (and so in Chats) as soon as Orbit made it. Rejects with Orbit's refusal (its `status` says 404
 * for a template that stopped being shared), so the dialog can say so; undefined when the answer was not a Brick.
 */
export async function makeMyBrickFromTemplate(
    templateId: string,
    name?: string,
    fromDiscover = false,
    version?: number
): Promise<{ brick: BrickCard; used: UsedTemplate } | undefined> {
    const asked = generation;
    const used = parseUsedTemplate(await botApiService.useTemplate(templateId, name, fromDiscover, version));
    const made = parseBrickCard(used?.brick);
    if (!used || !made || asked !== generation) return undefined;
    changed();
    bricks.update((list) => [...(list ?? []).filter((brick) => brick.id !== made.id), made]);
    return { brick: made, used };
}

/**
 * Deletes one of the person's Bricks (#1996). It leaves the list and Chats at once and waits under Deleted, where Undo
 * brings it back. False when Orbit refused: the Brick is still there.
 */
export async function deleteMyBrick(brickId: string): Promise<boolean> {
    const asked = generation;
    try {
        const answer = (await botApiService.deleteMyBrick(brickId)) as { brick?: unknown };
        // The bot server stops the Brick now, not within the minute
        tellBrickChanged(brickId);
        if (asked !== generation) return false;
        const gone = parseDeletedBricks({ deleted: [answer?.brick] })[0];
        changed();
        bricks.update((list) => list?.filter((brick) => brick.id !== brickId));
        if (gone) deleted.update((list) => [...list.filter((brick) => brick.id !== brickId), gone]);
        // The answer says the Brick but not always the day: the list does
        if (!gone) loadMyBricks().catch((error: unknown) => console.warn(error));
        return true;
    } catch (error) {
        console.warn("Could not delete a Brick", error);
        return false;
    }
}

/** Brings a deleted Brick back (#1996), with its chat and what it remembers. False when it could not be. */
export async function undoMyBrick(brickId: string): Promise<boolean> {
    const asked = generation;
    let back: BrickCard | undefined;
    try {
        back = parseBrickCard(((await botApiService.undoMyBrick(brickId)) as { brick?: unknown })?.brick);
    } catch (error) {
        console.warn("Could not bring a Brick back", error);
        return false;
    }
    tellBrickChanged(brickId);
    // Signed out meanwhile: the Brick that came back is the person before's, and never shows to whoever is here now
    if (asked !== generation) return false;
    if (back) {
        const card = back;
        changed();
        deleted.update((list) => list.filter((brick) => brick.id !== brickId));
        bricks.update((list) => [...(list ?? []).filter((brick) => brick.id !== card.id), card]);
        return true;
    }
    // The answer did not say the Brick: the list says whether it is back, and Undo stays until it does. A list read
    // still out from before the Undo is older than it, so it reads again rather than answer for it.
    changed();
    await loadMyBricks();
    if (asked !== generation) return false;
    return (get(bricks) ?? []).some((brick) => brick.id === brickId);
}

/** Tells the bot server a Brick changed so it reads it again now. Best effort: the operation is done either way. */
function tellBrickChanged(brickId: string): void {
    Promise.resolve(botApiService.tellBrickChanged(brickId)).catch((error: unknown) =>
        console.warn("Could not tell the bot server a Brick changed", error)
    );
}

/** For tests and for a person who signs out without a reload. */
export function forgetMyBricks(): void {
    generation++;
    loading = undefined;
    switching = 0;
    lastReadThrew = false;
    bricks.set(undefined);
    listFailed.set(false);
    deleted.set([]);
    team.set(NO_TEAM);
    undoDays.set(undefined);
    settled.set(false);
}

/**
 * The person's own chat address, which a Brick's chat address is made from. It is known only once the chat has signed
 * in, which can be after the Bricks were read: the chat says so (refreshMyChatId), and the addresses below follow.
 */
const myChatIdNow = writable<string | null>(null);

/** Reads the person's chat address again: called when the chat comes online and whenever the Bricks are read. */
export function refreshMyChatId(): void {
    myChatIdNow.set(localUserStore.getChatId());
}

/**
 * After a change to who is in a Brick (joining, leaving, adding): the lists are read again. A list read that began before
 * the change is not put back over it.
 */
export async function reloadAfterTeamChange(): Promise<void> {
    changed();
    await loadMyBricksAfterPending();
}

/** A Brick shared with the person, as the card their chat draws it from. */
export function sharedAsCard(shared: SharedBrickCard): BrickCard {
    const { id, name, description, characterTextureId, enabled, hello, createdAt } = shared;
    return { id, name, description, characterTextureId, enabled, isDefault: false, hello, createdAt };
}

/** The Bricks shared with the person by chat address: their chats are drawn as that Brick, like the person's own. */
export const sharedBricksByChatId: Readable<Map<string, BrickCard>> = derived([team, myChatIdNow], ([$team]) => {
    const byChatId = new Map<string, BrickCard>();
    const myChatId = localUserStore.getChatId();
    for (const shared of $team.shared) {
        const chatId = brickChatId(shared.id, myChatId);
        if (chatId) byChatId.set(chatId, sharedAsCard(shared));
    }
    return byChatId;
});

/** The Bricks the person was in, by chat address: their old chats keep their name and picture, and say they are over. */
export const formerBricksByChatId: Readable<Map<string, FormerBrick>> = derived([team, myChatIdNow], ([$team]) => {
    const byChatId = new Map<string, FormerBrick>();
    const myChatId = localUserStore.getChatId();
    for (const former of $team.former) {
        const chatId = brickChatId(former.id, myChatId);
        if (chatId) byChatId.set(chatId, former);
    }
    return byChatId;
});

/** The chat addresses of the Bricks that wait under Deleted: their chats are out of Chats until Undo. */
export const myDeletedBrickChatIds: Readable<ReadonlySet<string>> = derived([deleted, myChatIdNow], ([$deleted]) => {
    const myChatId = localUserStore.getChatId();
    const chatIds = new Set<string>();
    for (const brick of $deleted) {
        const chatId = brickChatId(brick.id, myChatId);
        if (chatId) chatIds.add(chatId);
    }
    return chatIds;
});

/** The person's Bricks by chat address, so the chat knows which of its direct chats are with one of them. */
export const myBricksByChatId: Readable<Map<string, BrickCard>> = derived([bricks, myChatIdNow], ([$bricks]) => {
    const byChatId = new Map<string, BrickCard>();
    const myChatId = localUserStore.getChatId();
    for (const brick of $bricks ?? []) {
        const chatId = brickChatId(brick.id, myChatId);
        if (chatId) byChatId.set(chatId, brick);
    }
    return byChatId;
});

/** The person's own Bricks and those shared with them, by chat address: each has a row in Chats before it has a chat. */
export const myAndSharedBricksByChatId: Readable<Map<string, BrickCard>> = derived(
    [myBricksByChatId, sharedBricksByChatId],
    ([$own, $shared]) => ($shared.size === 0 ? $own : new Map([...$own, ...$shared]))
);

/**
 * Names by chat address with the person's own Bricks, and those shared with them, laid over: what Orbit calls a Brick now
 * wins over the name from the map, which a Brick standing there keeps until its room reads it again, so a rename shows
 * the same everywhere.
 */
export function withMyBrickNames(names: Readable<Map<string, string>>): Readable<Map<string, string>> {
    return derived([names, myAndSharedBricksByChatId], ([$names, $byChatId]) => {
        if ($byChatId.size === 0) return $names;
        const all = new Map($names);
        for (const [chatId, brick] of $byChatId) all.set(chatId, brick.name);
        return all;
    });
}

/**
 * What the chat knows about people it only meets in a direct chat (their name and picture, asked of Orbit), with the
 * person's own Bricks added: a Brick stands in no room, so nothing else says what it looks like or is called now.
 */
export function withMyBricks(people: Readable<Map<string, ChatPerson>> | undefined): Readable<Map<string, ChatPerson>> {
    const known = people ?? readable(new Map<string, ChatPerson>());
    return derived(
        [known, myBricksByChatId, sharedBricksByChatId, formerBricksByChatId],
        ([$people, $own, $shared, $former]) => {
            if ($own.size === 0 && $shared.size === 0 && $former.size === 0) return $people;
            const all = new Map($people);
            for (const [chatId, brick] of [...$former, ...$shared, ...$own]) {
                all.set(chatId, { name: brick.name, picture: brickPicture(brick.characterTextureId) });
            }
            return all;
        }
    );
}
