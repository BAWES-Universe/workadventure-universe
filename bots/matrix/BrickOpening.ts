import { createHash } from 'node:crypto';
import type { MatrixAppServiceClient } from './MatrixAppServiceClient';

export const BRICK_HELLO = 'universe.brick_hello';
export type OpeningStatus = 'saved' | 'existing' | 'wait' | 'unavailable';
type Reader = Pick<MatrixAppServiceClient, 'getRecentMessages'>;
type Room = { bot: string; roomId: string; alone: () => boolean };

// The room, not the current wording or the device, determines the transaction.
// The history check still works after the homeserver's transaction cache expires.
export async function saveOpening(
    client: Reader,
    room: Room,
    words: string,
    send: (content: Record<string, unknown>, txn: string) => Promise<string | undefined>
): Promise<OpeningStatus> {
    if (!words.trim() || !room.alone()) return 'unavailable';
    try {
        const prior = await client.getRecentMessages(room.bot, room.roomId, 1, {
            types: ['m.room.message', 'm.room.encrypted', 'm.sticker', 'm.poll.start'],
        });
        if (prior.length) return 'existing';
        if (!room.alone()) return 'unavailable';
        const txn =
            'brick-hello:' +
            createHash('sha256')
                .update(JSON.stringify([room.bot, room.roomId]))
                .digest('hex');
        const id = await send({ msgtype: 'm.text', body: words, [BRICK_HELLO]: true }, txn);
        return id ? 'saved' : 'wait';
    } catch {
        // A missed receipt isn't proof the room is empty. The next open can read back the actual event.
        return 'wait';
    }
}

// Take the original event, never a later template or text supplied by the person.
// A carried chat, a redaction, a message from another member or an edit is not an opening.
export async function readOpening(client: Reader, room: Room): Promise<string | undefined> {
    if (!room.alone()) return;
    try {
        const messages = await client.getRecentMessages(room.bot, room.roomId, 8, { types: ['m.room.message'], senders: [room.bot] });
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
            return;
        return content.body;
    } catch {
        return;
    }
}
