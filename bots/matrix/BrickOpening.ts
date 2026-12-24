import { createHash } from 'node:crypto';
import type { HistoryWalk, MatrixAppServiceClient } from './MatrixAppServiceClient';

export const BRICK_HELLO = 'universe.brick_hello';
export type OpeningStatus = 'saved' | 'existing' | 'wait' | 'unavailable';
type Reader = Pick<MatrixAppServiceClient, 'getRecentMessages'>;
type FirstReader = Pick<MatrixAppServiceClient, 'getOldestMessages'>;
type Room = { bot: string; roomId: string; alone: () => boolean };
const SPOKEN_TYPES = ['m.room.message', 'm.room.encrypted', 'm.sticker', 'm.poll.start'];
type Withdraw = (eventId: string, txn: string) => Promise<void>;
type Events = Awaited<ReturnType<FirstReader['getOldestMessages']>>;

const isGreeting = (event: Events[number] | undefined, bot: string): boolean => event?.sender === bot && event.content?.[BRICK_HELLO] === true;

/**
 * One rule for every reader: a greeting is the opening only when nothing was said before it. One that something came before is
 * taken back by whoever sees it, so a take-back that failed (or a look that could not be made) is made again by the next reader.
 */
async function takeBackLate(oldest: Events, room: Room, withdraw: Withdraw): Promise<void> {
    const at = oldest.findIndex((event) => isGreeting(event, room.bot));
    if (at <= 0 || !room.alone()) return;
    await withdraw(oldest[at].event_id, `brick-hello-late:${oldest[at].event_id}`);
}

/** The history is longer than can be read to its beginning. It only grows, so asking again cannot help. */
const tooLong = (error: unknown): boolean => error instanceof Error && error.name === 'HistoryTooLong';

/** What a look at the saved opening found: its words, nothing there, or a look that could not be made (never the same as nothing). */
export type OpeningRead = { words: string | undefined } | { failed: true };

// The room, not the current wording or the device, determines the transaction.
// The history check still works after the homeserver's transaction cache expires.
export async function saveOpening(
    client: Reader & FirstReader,
    room: Room,
    words: string,
    send: (content: Record<string, unknown>, txn: string) => Promise<string | undefined>,
    /** Takes the greeting back out of the room (Matrix keeps its place and drops its words). */
    withdraw: (eventId: string, txn: string) => Promise<void>
): Promise<OpeningStatus> {
    if (!words.trim() || !room.alone()) return 'unavailable';
    try {
        const prior = await client.getRecentMessages(room.bot, room.roomId, 1, { types: SPOKEN_TYPES });
        if (prior.length) {
            // An earlier try may have left its greeting behind words that reached the room first (its look or its take-back failed)
            const oldest = await client.getOldestMessages(room.bot, room.roomId, 8, { types: SPOKEN_TYPES }).catch((error: unknown) => {
                if (tooLong(error)) return [];
                throw error;
            });
            await takeBackLate(oldest, room, withdraw);
            return 'existing';
        }
        if (!room.alone()) return 'unavailable';
        const txn =
            'brick-hello:' +
            createHash('sha256')
                .update(JSON.stringify([room.bot, room.roomId]))
                .digest('hex');
        const id = await send({ msgtype: 'm.text', body: words, [BRICK_HELLO]: true }, txn);
        if (!id) return 'wait';
        // The device stops waiting after a few seconds, so the person's first message can reach the room while this one is on
        // its way. The history check above cannot see that. Read the room again: a greeting that did not come first is taken
        // back, so the chat never shows the Brick's hello after the person's words.
        return (await arrivedLate(client, room, id, txn, withdraw)) ? 'existing' : 'saved';
    } catch {
        // A missed receipt isn't proof the room is empty. The next open can read back the actual event.
        return 'wait';
    }
}

async function arrivedLate(client: Reader, room: Room, eventId: string, txn: string, withdraw: (eventId: string, txn: string) => Promise<void>): Promise<boolean> {
    // A read that fails proves nothing either way: the caller answers `wait`, and the next try looks again
    const found = await client.getRecentMessages(room.bot, room.roomId, 20, { types: SPOKEN_TYPES });
    const at = found.findIndex((event) => event.event_id === eventId);
    if (at <= 0) return false;
    await withdraw(eventId, `${txn}:late`);
    return true;
}

/** A reply waits for the read-back this long at most, and the read-back goes back through this many pages of the history at most. */
const READ_BACK_MS = 2000;
const READ_BACK_PAGES = 3;
/** Read-backs that ran out of pages, by room, so the next turn goes further back. The oldest are forgotten first (they start over). */
const WALKS_KEPT = 500;
const walks = new WeakMap<FirstReader, Map<string, HistoryWalk>>();

/**
 * The saved greeting of a chat, for the reply that is about to be made: never a long wait for it. A read that takes too long counts
 * as one that could not be made (asked again next turn). So does a history too long for its few pages: they can be filled by edits
 * and notices the Brick never remembers, so the next turn reads on from where this one stopped.
 */
export async function readOpening(client: FirstReader, room: Room, withdraw?: Withdraw): Promise<OpeningRead> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<OpeningRead>((resolve) => {
        timer = setTimeout(() => resolve({ failed: true }), READ_BACK_MS);
    });
    try {
        return await Promise.race([lookForOpening(client, room, withdraw), late]);
    } finally {
        clearTimeout(timer);
    }
}

// Take the original event, never a later template or text supplied by the person.
// A carried chat, a redaction, a message from another member or an edit is not an opening, and neither is a greeting that
// something was said before (the same rule that takes it back, so the Brick never remembers a greeting the chat does not keep).
async function lookForOpening(client: FirstReader, room: Room, withdraw?: Withdraw): Promise<OpeningRead> {
    if (!room.alone()) return { words: undefined };
    const unfinished = walks.get(client) ?? new Map<string, HistoryWalk>();
    walks.set(client, unfinished);
    const key = JSON.stringify([room.bot, room.roomId]);
    const walk = unfinished.get(key) ?? { found: [] };
    unfinished.set(key, walk);
    if (unfinished.size > WALKS_KEPT) unfinished.delete(unfinished.keys().next().value as string);
    try {
        // The room's very first words, wherever the history has got to since (the newest ones say nothing about what came first)
        const oldest = await client.getOldestMessages(room.bot, room.roomId, 8, { types: SPOKEN_TYPES }, READ_BACK_PAGES, walk);
        unfinished.delete(key);
        const first = oldest[0];
        const content = first?.content;
        if (!isGreeting(first, room.bot)) {
            if (withdraw) await takeBackLate(oldest, room, withdraw);
            return { words: undefined };
        }
        if (
            !room.alone() ||
            (first.room_id && first.room_id !== room.roomId) ||
            content?.msgtype !== 'm.text' ||
            content['m.relates_to'] ||
            typeof content.body !== 'string' ||
            !content.body.trim()
        )
            return { words: undefined };
        return { words: content.body };
    } catch {
        // A look that could not be made, or did not get to the beginning, is not an empty room: the caller keeps asking until it knows
        return { failed: true };
    }
}

/**
 * A chat carried over from the person's time as a guest is the opening, whatever device got here first. If another device of theirs
 * already saved the greeting, take it back before the carried chat goes in, so the server (not one device's local history) decides.
 * The greeting is searched from the beginning of the room (it is the first thing the Brick said), so any number of later messages
 * of the Brick, the carried chat among them, never push it out of sight. Once the person has written in the room it is no longer an
 * opening to replace: the chat is theirs, and the greeting stays where it was said.
 * `mayWithdraw` is asked only when there is a greeting to take back (a throw means "cannot say now").
 * A history too long to read to its beginning is an old chat, not one with an opening still to decide: nothing is changed.
 */
export async function withdrawOpening(client: FirstReader, room: Room, withdraw: Withdraw, mayWithdraw?: () => Promise<boolean>): Promise<void> {
    let greetings: Events;
    try {
        const messages = await client.getOldestMessages(room.bot, room.roomId, 8, { types: ['m.room.message'], senders: [room.bot] });
        greetings = messages.filter((event) => isGreeting(event, room.bot));
        if (!greetings.length) return;
        if (mayWithdraw && !(await mayWithdraw())) return;
        // Asked AFTER the greeting was found: the person's words may have reached the room while that look was out
        const written = await client.getOldestMessages(room.bot, room.roomId, 1, { types: SPOKEN_TYPES, not_senders: [room.bot] });
        if (written.length) return;
    } catch (error) {
        if (tooLong(error)) return;
        throw error;
    }
    // A room someone joined is not a place to change anything for this person
    if (!room.alone()) return;
    await Promise.all(greetings.map((event) => withdraw(event.event_id, `brick-hello-withdrawn:${event.event_id}`)));
}
