import { createHash } from 'node:crypto';
import type { MatrixAppServiceClient } from './MatrixAppServiceClient';

export const BRICK_HELLO = 'universe.brick_hello';
export type OpeningStatus = 'saved' | 'existing' | 'wait' | 'unavailable';
type Reader = Pick<MatrixAppServiceClient, 'getRecentMessages'>;
type FirstReader = Pick<MatrixAppServiceClient, 'getOldestMessages'>;
type Room = { bot: string; roomId: string; alone: () => boolean };
const SPOKEN_TYPES = ['m.room.message', 'm.room.encrypted', 'm.sticker', 'm.poll.start'];

/** What a look at the saved opening found: its words, nothing there, or a look that could not be made (never the same as nothing). */
export type OpeningRead = { words: string | undefined } | { failed: true };

// The room, not the current wording or the device, determines the transaction.
// The history check still works after the homeserver's transaction cache expires.
export async function saveOpening(
    client: Reader,
    room: Room,
    words: string,
    send: (content: Record<string, unknown>, txn: string) => Promise<string | undefined>,
    /** Takes the greeting back out of the room (Matrix keeps its place and drops its words). */
    withdraw: (eventId: string, txn: string) => Promise<void>
): Promise<OpeningStatus> {
    if (!words.trim() || !room.alone()) return 'unavailable';
    try {
        const prior = await client.getRecentMessages(room.bot, room.roomId, 1, { types: SPOKEN_TYPES });
        if (prior.length) return 'existing';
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
    let found: Awaited<ReturnType<Reader['getRecentMessages']>>;
    try {
        found = await client.getRecentMessages(room.bot, room.roomId, 20, { types: SPOKEN_TYPES });
    } catch {
        // Not provable either way: keep the greeting. The next open reads the real room.
        return false;
    }
    const at = found.findIndex((event) => event.event_id === eventId);
    if (at <= 0) return false;
    await withdraw(eventId, `${txn}:late`);
    return true;
}

// Take the original event, never a later template or text supplied by the person.
// A carried chat, a redaction, a message from another member or an edit is not an opening.
export async function readOpening(client: FirstReader, room: Room): Promise<OpeningRead> {
    if (!room.alone()) return { words: undefined };
    try {
        // The room's first words from the Brick, wherever the history has got to since (the newest ones say nothing about what came first)
        const messages = await client.getOldestMessages(room.bot, room.roomId, 8, { types: ['m.room.message'], senders: [room.bot] });
        const first = messages[0];
        const content = first?.content;
        if (
            !room.alone() ||
            first?.sender !== room.bot ||
            (first.room_id && first.room_id !== room.roomId) ||
            content?.msgtype !== 'm.text' ||
            content[BRICK_HELLO] !== true ||
            content['m.relates_to'] ||
            typeof content.body !== 'string' ||
            !content.body.trim()
        )
            return { words: undefined };
        return { words: content.body };
    } catch {
        // A look that could not be made is not an empty room: the caller keeps asking until it knows.
        return { failed: true };
    }
}

/**
 * A chat carried over from the person's time as a guest is the opening, whatever device got here first. If another device of theirs
 * already saved the greeting, take it back before the carried chat goes in, so the server (not one device's local history) decides.
 * The greeting is searched from the beginning of the room (it is the first thing the Brick said), so any number of later messages
 * of the Brick, the carried chat among them, never push it out of sight. Once the person has written in the room it is no longer an
 * opening to replace: the chat is theirs, and the greeting stays where it was said.
 */
export async function withdrawOpening(client: FirstReader, room: Room, withdraw: (eventId: string, txn: string) => Promise<void>): Promise<void> {
    const messages = await client.getOldestMessages(room.bot, room.roomId, 8, { types: ['m.room.message'], senders: [room.bot] });
    const greetings = messages.filter((event) => event.sender === room.bot && event.content?.[BRICK_HELLO] === true);
    if (!greetings.length) return;
    // Asked AFTER the greeting was found: the person's words may have reached the room while that look was out
    const written = await client.getOldestMessages(room.bot, room.roomId, 1, { types: SPOKEN_TYPES, not_senders: [room.bot] });
    if (written.length) return;
    // A room someone joined is not a place to change anything for this person
    if (!room.alone()) return;
    await Promise.all(greetings.map((event) => withdraw(event.event_id, `brick-hello-withdrawn:${event.event_id}`)));
}
