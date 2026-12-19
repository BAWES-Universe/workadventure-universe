/**
 * The words of a Brick's card reply go out first, with a letter tile for every item; the pictures follow in ONE quiet edit of the same message
 * (agreed rules D5). Nothing here waits for a picture, and a picture that is late or refused leaves the tiles as they were.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { buildReplyBlocks, onlyAddsPictures, parseReplyBlocks, type ReplyCard } from '../../libs/shared-utils/src/ReplyCards';
import { lampShortlist } from '../../libs/shared-utils/src/ReplyCards/fixtures';

const found = vi.hoisted(() => ({ runs: 0, answers: [] as unknown[], stall: false, before: undefined as undefined | (() => void | Promise<unknown>) }));
vi.mock('../services/CardPictures', () => ({
    CardPictureFinder: class {
        async findEach(items: unknown[], _budget: number, onResult: (index: number, result: unknown) => Promise<void>, signal?: AbortSignal) {
            found.runs++;
            if (found.stall) {
                await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
                return;
            }
            await found.before?.();
            for (let index = 0; index < items.length; index++) await onResult(index, found.answers[index] ?? { miss: 'budget' });
        }
    },
}));

const config = {
    homeserverUrl: 'http://hs',
    domain: 'matrix.test',
    asToken: 'as-secret',
    hsToken: 'hs-secret',
};
const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

// Loosely typed so tests can reach the vi.fn helpers on each method.
function makeClient(): any {
    return {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async (): Promise<string | null> => 'Guide'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async () => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
        getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
        getMessagesPage: vi.fn(
            async (): Promise<{ events: MatrixEvent[]; end?: string }> => ({
                events: [],
                end: undefined,
            })
        ),
        redactEvent: vi.fn(async () => undefined),
        forgetRoom: vi.fn(async () => undefined),
        uploadMedia: vi.fn(async () => 'mxc://matrix.test/abc'),
        getHistoryVisibility: vi.fn(async (): Promise<string | null> => 'shared'),
        getHistoryVisibilityAt: vi.fn(async (): Promise<string | null> => 'shared'),
        downloadMedia: vi.fn(async () => ({
            data: Buffer.from('hi'),
            contentType: 'text/plain',
        })),
    };
}

function makeDeps(): any {
    const rooms = new Map<string, string>();
    return {
        getBotConfig: vi.fn(
            async () =>
                ({
                    botId: BOT,
                    name: 'Guide',
                    enabled: true,
                    aiProviderRef: 'p',
                } as never)
        ),
        checkAccess: vi.fn(async () => ({
            allowed: true,
            reason: null,
            user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false },
        })),
        reply: vi.fn(async (): Promise<any> => ({ text: 'Hello Alice!', media: [] })),
        restingLine: vi.fn(async () => 'The ship is in the harbour, come back later!'),
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
            // The owed-forget record the purge writes before it leaves a room (R29): an in-memory copy of the shared store's
            ...(() => {
                const owed = new Set<string>();
                return {
                    rememberPendingForget: vi.fn(async (u: string, r: string) => void owed.add(`${u}|${r}`)),
                    pendingForgetsOf: vi.fn(async (u: string) => [...owed].filter((k) => k.startsWith(`${u}|`)).map((k) => k.slice(u.length + 1))),
                    allPendingForgets: vi.fn(async () =>
                        [...owed].map((k) => ({
                            matrixUserId: k.slice(0, k.indexOf('|')),
                            roomId: k.slice(k.indexOf('|') + 1),
                        }))
                    ),
                    clearPendingForget: vi.fn(async (u: string, r: string) => void owed.delete(`${u}|${r}`)),
                };
            })(),
        },
    };
}

const invite = (overrides: Partial<MatrixEvent> = {}, content: Record<string, unknown> = { membership: 'invite', is_direct: true }): MatrixEvent => ({
    type: 'm.room.member',
    room_id: ROOM,
    sender: ALICE,
    event_id: '$i',
    state_key: BOT_USER,
    content,
    ...overrides,
});
const message = (body: string, sender = ALICE): MatrixEvent => ({
    type: 'm.room.message',
    room_id: ROOM,
    sender,
    event_id: `$m${Math.random()}`,
    content: { msgtype: 'm.text', body },
});

const bare = JSON.parse(JSON.stringify(lampShortlist)) as ReplyCard;
if (bare.kind === 'shortlist') for (const item of bare.items) delete item.picture;
const built = buildReplyBlocks([{ text: 'Three warm lamps.' }, { card: bare }]);
if (!built.ok) throw new Error('fixture does not build');
const wanted = [
    {
        segment: 1,
        item: 0,
        title: 'Lumo Fold Lamp',
        link: 'https://lumo-store.example/fold',
    },
    {
        segment: 1,
        item: 1,
        title: 'Mush Mini',
        link: 'https://atelier-home.example/mush',
    },
];
const thumb = {
    data: Buffer.from([0xff, 0xd8, 0xff, 0]),
    mime: 'image/jpeg',
    width: 256,
    height: 192,
};

describe('a Brick card reply on Matrix', () => {
    let client: any;
    let deps: any;
    let bridge: MatrixDmBridge;

    beforeEach(() => {
        found.answers = [];
        found.runs = 0;
        found.stall = false;
        client = makeClient();
        deps = makeDeps();
        bridge = new MatrixDmBridge(config, client as never, deps);
        deps.reply.mockResolvedValue({
            text: built.reply.body,
            media: [],
            cards: { blocks: built.reply.blocks, wanted },
        });
    });

    const cardSends = () => client.sendMessage.mock.calls.map((call: any[]) => call[2]).filter((content: any) => content?.['universe.blocks'] || content?.['m.new_content']);

    it('sends the words and the card at once, with no picture in it, and does not wait for the pictures', async () => {
        found.stall = true;
        await bridge.onEvent(invite());
        const started = Date.now();
        await bridge.onEvent(message('lamps?'));
        const first = cardSends()[0];
        expect(first.body).toBe(built.reply.body);
        expect(JSON.stringify(first['universe.blocks'])).not.toContain('"picture"');
        // The words are out although the picture lookup is still stuck: nothing waited for it
        expect(Date.now() - started).toBeLessThan(2_000);
        expect(client.uploadMedia).not.toHaveBeenCalled();
    });

    it('then edits the SAME message once, only adding the pictures that were found, stored in this chat', async () => {
        found.answers = [{ thumbnail: thumb }, { miss: 'no_image' }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(cardSends()).toHaveLength(2));
        const [first, edit] = cardSends();
        expect(client.uploadMedia).toHaveBeenCalledTimes(1);
        expect(edit['m.relates_to']).toEqual({
            rel_type: 'm.replace',
            event_id: '$words',
        });
        expect(edit['m.new_content'].body).toBe(built.reply.body);
        expect(edit['m.new_content'].msgtype).toBe('m.text');
        const before = parseReplyBlocks(first.body, first['universe.blocks']);
        const after = parseReplyBlocks(edit['m.new_content'].body, edit['m.new_content']['universe.blocks']);
        // The same rule the game applies: only pictures added to items that had none
        expect(onlyAddsPictures(before, after)).toBe(true);
        const items = (
            after.segments.find((segment) => segment.card)?.card as {
                items: { picture?: { media: string } }[];
            }
        ).items;
        expect(items.map((item) => item.picture?.media)).toEqual(['mxc://matrix.test/abc', undefined, undefined]);
    });

    it('sends no edit at all when no picture was found or stored: the tiles stay', async () => {
        found.answers = [{ miss: 'not_product_page' }, { miss: 'no_image' }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(cardSends()).toHaveLength(1);
        client.uploadMedia.mockRejectedValue(new Error('down'));
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        await bridge.onEvent(message('again?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
    });

    it('adds nothing when the words did not get an event id (nothing to edit)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue(undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(client.uploadMedia).not.toHaveBeenCalled();
    });

    it('sends no edit when the whole edit would pass the size the server allows (the words go in it twice, escaped)', async () => {
        const quoted = buildReplyBlocks([{ text: `${'"'.repeat(11_000)} ` }, { card: bare }]);
        if (!quoted.ok) throw new Error('fixture does not build');
        deps.reply.mockResolvedValue({ text: quoted.reply.body, media: [], cards: { blocks: quoted.reply.blocks, wanted } });
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_refused:edit_too_big'));
        log.mockRestore();
        // the words and the tiles went; the edit did not, and no picture was looked for or put in the chat's media for it
        expect(cardSends()).toHaveLength(1);
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
        expect(client.uploadMedia).not.toHaveBeenCalled();
    });

    it('puts nothing in the chat\'s media once the Brick is being deleted (the edit that would use it is refused)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        found.before = () => (bridge as any).purgedBots.add(BOT);
        try {
            await bridge.onEvent(message('lamps?'));
            await new Promise((resolve) => setTimeout(resolve, 150));
        } finally {
            found.before = undefined;
        }
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
    });

    it('sends no edit when a third person joined the chat before the edit (the edit repeats the words in a new event for everyone in the room)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        // the homeserver now lists a third member; the bridge was not told by an event
        found.before = () => client.getJoinedMembers.mockResolvedValue([ALICE, BOT_USER, BOB]);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_refused:chat_not_theirs'));
        } finally {
            found.before = undefined;
            log.mockRestore();
        }
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
    });

    it('sends no edit in a room that hides earlier events from someone who joins later (or whose setting cannot be read)', async () => {
        for (const visibility of ['joined', 'invited', null]) {
            client.sendMessage.mockClear();
            client.uploadMedia.mockClear();
            client.getHistoryVisibility.mockResolvedValue(visibility);
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_refused:chat_not_theirs'));
            log.mockRestore();
            expect(client.uploadMedia).not.toHaveBeenCalled();
            expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
        }
    });

    it('sends no edit when the room hid earlier events when the words were sent, even if it shows them now', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        client.getHistoryVisibility.mockResolvedValue('shared');
        client.getHistoryVisibilityAt.mockResolvedValue('joined');
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_refused:chat_not_theirs'));
        log.mockRestore();
        expect(client.getHistoryVisibilityAt).toHaveBeenCalledWith(BOT_USER, ROOM, '$words');
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
    });

    it('sends no edit when the room went from shared to world_readable after the words (a wider audience than the original event had)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        client.getHistoryVisibilityAt.mockResolvedValue('shared');
        client.getHistoryVisibility.mockResolvedValue('world_readable');
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_refused:chat_not_theirs'));
        log.mockRestore();
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
    });

    it('sends no edit once the clearing of the chat has begun, even if that clearing failed and released its gate (the chat still looks theirs alone)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        // A clearing of the room is asked for while the pictures are looked for: it counts from that moment, whatever becomes of it. The room's members and the
        // Brick's gate look exactly as before (that is what a failed clearing leaves)
        found.before = () => (bridge as any).purgeRoom(BOT, BOT_USER, ROOM).catch(() => undefined);
        client.getMessagesPage.mockRejectedValue(new Error('down'));
        try {
            await bridge.onEvent(message('lamps?'));
            await new Promise((resolve) => setTimeout(resolve, 300));
        } finally {
            found.before = undefined;
        }
        expect((bridge as any).clearEpochs.get(ROOM)).toBeGreaterThan(0);
        expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(0);
    });

    it('looks for nothing and edits nothing when no item of the card wants a picture (the words and the tiles are the whole reply)', async () => {
        deps.reply.mockResolvedValue({ text: built.reply.body, media: [], cards: { blocks: built.reply.blocks, wanted: [] } });
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(cardSends()).toHaveLength(1);
        expect(found.runs).toBe(0);
        // Nothing of the picture path is even started: the room is not asked about its history setting for it
        expect(client.getHistoryVisibilityAt).not.toHaveBeenCalled();
        expect(client.uploadMedia).not.toHaveBeenCalled();
    });

    describe('the room changes after the edit went out (Matrix cannot send "only if the room still reads the same")', () => {
        const editSent = () => client.sendMessage.mockResolvedValueOnce('$words').mockResolvedValue('$edit');

        it('leaves the edit alone when the room still reads the way it did at the words', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            editSent();
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(cardSends()).toHaveLength(2));
            await vi.waitFor(() => expect(client.getHistoryVisibilityAt).toHaveBeenCalledWith(BOT_USER, ROOM, '$edit'));
            expect(client.redactEvent).not.toHaveBeenCalled();
        });

        it('takes the edit back when the setting at the edit differs from the one at the words', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            editSent();
            client.getHistoryVisibilityAt.mockImplementation(async (_user: string, _room: string, event: string) => (event === '$edit' ? 'world_readable' : 'shared'));
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$edit', expect.any(String), expect.any(String)));
            expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_edit_redacted:visibility_changed');
            log.mockRestore();
            // Only the edit is taken back, never the words
            expect(client.redactEvent.mock.calls.map((call: any[]) => call[2])).not.toContain('$words');
        });

        it('keeps a take-back that failed and tries it again with the same transaction id until the homeserver takes it', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            editSent();
            client.getHistoryVisibilityAt.mockImplementation(async (_user: string, _room: string, event: string) => (event === '$edit' ? 'world_readable' : 'shared'));
            (bridge as any).redactionRetryDelaysMs = [10, 10];
            // down twice (a 503, then a dropped connection), then up
            client.redactEvent.mockRejectedValueOnce(new Error('503')).mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValue(undefined);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(client.redactEvent).toHaveBeenCalledTimes(3));
            warn.mockRestore();
            // every try is for the edit and carries the same transaction id (one redaction in the room, not three)
            const tries = client.redactEvent.mock.calls.map((call: any[]) => [call[2], call[3]]);
            expect(new Set(tries.map((entry: any[]) => entry.join('|'))).size).toBe(1);
            expect(tries[0][0]).toBe('$edit');
            await vi.waitFor(() => expect((bridge as any).pendingRedactions.size).toBe(0));
            await new Promise((resolve) => setTimeout(resolve, 60));
            expect(client.redactEvent).toHaveBeenCalledTimes(3);
        });

        it('makes one last try when the bridge stops, and leaves no timer behind', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            editSent();
            client.getHistoryVisibilityAt.mockImplementation(async (_user: string, _room: string, event: string) => (event === '$edit' ? 'world_readable' : 'shared'));
            (bridge as any).redactionRetryDelaysMs = [60_000];
            client.redactEvent.mockRejectedValueOnce(new Error('503')).mockResolvedValue(undefined);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect((bridge as any).pendingRedactions.size).toBe(1));
            await bridge.stop(50);
            warn.mockRestore();
            expect(client.redactEvent).toHaveBeenCalledTimes(2);
            expect((bridge as any).pendingRedactions.size).toBe(0);
        });

        it('takes the edit back when the setting at the edit cannot be read', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            editSent();
            client.getHistoryVisibilityAt.mockImplementation(async (_user: string, _room: string, event: string) => {
                if (event === '$edit') throw new Error('down');
                return 'shared';
            });
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$edit', expect.any(String), expect.any(String)));
        });

        it('takes the edit back when someone joined the room by the time it was sent', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            editSent();
            await bridge.onEvent(invite());
            let calls = 0;
            const real = (bridge as any).isOnlyTheTwoOf.bind(bridge);
            (bridge as any).isOnlyTheTwoOf = async (...args: unknown[]) => (++calls >= 3 ? false : real(...args));
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$edit', expect.any(String), expect.any(String)));
        });
    });

    it('counts pictures that were stored but never used by a message, with the reason only', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        // the words get an id; the edit is refused (the chat was cleared meanwhile: nothing comes back)
        client.sendMessage.mockResolvedValueOnce('$words').mockResolvedValue(undefined);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_unused:edit_suppressed=2'));
        log.mockRestore();
    });

    describe('a reply made from someone\'s files', () => {
        const withNotes = () =>
            deps.reply.mockResolvedValue({
                text: built.reply.body,
                media: [],
                usedReviewNotes: true,
                cards: { blocks: built.reply.blocks, wanted },
            });

        it('gets no picture edit at all: the edit repeats the words in a new event, and a join not yet seen cannot be ruled out', async () => {
            withNotes();
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await new Promise((resolve) => setTimeout(resolve, 150));
            // the words and the tiles went; no pictures were even looked for or stored
            expect(cardSends()).toHaveLength(1);
            expect(client.uploadMedia).not.toHaveBeenCalled();
        });

        it('and the same reply without files still gets its pictures', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(cardSends().filter((content: any) => content['m.new_content'])).toHaveLength(1));
        });
    });
});
