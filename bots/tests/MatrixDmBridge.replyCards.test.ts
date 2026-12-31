/**
 * The words of a Brick's card reply go out first, with a letter tile for every item; the pictures follow in ONE event of their own that points at the
 * words and carries no word (agreed rules D5). Nothing here waits for a picture, and a picture that is late or refused leaves the tiles as they were.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { CARD_PICTURES_EVENT, applyCardPictures, buildReplyBlocks, type ReplyCard } from '../../libs/shared-utils/src/ReplyCards';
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
        sendEvent: vi.fn(async () => '$pictures'),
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

    // What was sent as a message with the card (the words), and what was sent as the pictures event
    const cardSends = () => client.sendMessage.mock.calls.map((call: any[]) => call[2]).filter((content: any) => content?.['universe.blocks']);
    const pictureEvents = (): [string, any][] => client.sendEvent.mock.calls.map((call: any[]) => [call[2], call[3]]);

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
        expect(pictureEvents()).toHaveLength(0);
    });

    it('then sends ONE event of its own that points at the words and carries only the pictures that were found, stored in this chat', async () => {
        found.answers = [{ thumbnail: thumb }, { miss: 'no_image' }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(pictureEvents()).toHaveLength(1));
        const first = cardSends()[0];
        const [type, content] = pictureEvents()[0];
        expect(client.uploadMedia).toHaveBeenCalledTimes(1);
        expect(type).toBe(CARD_PICTURES_EVENT);
        expect(content['m.relates_to']).toEqual({ rel_type: 'm.reference', event_id: '$words' });
        // It is not a message and repeats nothing of the reply: no body, no card field, no replacement of the words
        for (const key of ['body', 'msgtype', 'universe.blocks', 'm.new_content']) expect(content[key]).toBeUndefined();
        expect(JSON.stringify(content)).not.toContain('lamp');
        expect(JSON.stringify(content)).not.toContain('Lumo');
        // The words are never sent a second time and never replaced
        expect(client.sendMessage.mock.calls.filter((call: any[]) => call[2]?.['m.relates_to'])).toHaveLength(0);
        expect(cardSends()).toHaveLength(1);
        // The same rule the game applies: only pictures added to items that had none
        const after = applyCardPictures(first.body, first['universe.blocks'], content);
        const items = (after?.segments.find((segment) => segment.card)?.card as { items: { picture?: { media: string } }[] }).items;
        expect(items.map((item) => item.picture?.media)).toEqual(['mxc://matrix.test/abc', undefined, undefined]);
    });

    it('sends no event at all when no picture was found or stored: the tiles stay', async () => {
        found.answers = [{ miss: 'not_product_page' }, { miss: 'no_image' }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(cardSends()).toHaveLength(1);
        expect(pictureEvents()).toHaveLength(0);
        client.uploadMedia.mockRejectedValue(new Error('down'));
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        await bridge.onEvent(message('again?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(pictureEvents()).toHaveLength(0);
    });

    it('sends the words alone, with no card and no pictures, when the files notice rewrote them (#2247)', async () => {
        const claiming = buildReplyBlocks([{ text: 'I have attached the file. Three warm lamps.' }, { card: bare }]);
        if (!claiming.ok) throw new Error('fixture does not build');
        deps.reply.mockResolvedValue({ text: claiming.reply.body, media: [], cards: { blocks: claiming.reply.blocks, wanted } });
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        const said = [...client.sendMessage.mock.calls, ...client.sendText.mock.calls].map((call: any[]) => JSON.stringify(call[2])).join('\n');
        expect(said).not.toContain('I have attached the file');
        expect(cardSends()).toHaveLength(0);
        expect(pictureEvents()).toHaveLength(0);
    });

    it('adds nothing when the words did not get an event id (nothing to point at)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue(undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
    });

    it('keeps the pictures event small however long the words are (it carries none of them)', async () => {
        const quote = String.fromCharCode(34);
        const quoted = buildReplyBlocks([{ text: `${quote.repeat(11_000)} ` }, { card: bare }]);
        if (!quoted.ok) throw new Error('fixture does not build');
        deps.reply.mockResolvedValue({ text: quoted.reply.body, media: [], cards: { blocks: quoted.reply.blocks, wanted } });
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(pictureEvents()).toHaveLength(1));
        expect(JSON.stringify(pictureEvents()[0][1]).length).toBeLessThan(1_000);
    });

    it.each([0, 1])(
        'starts no upload when the Brick is deleted in the very turn between the answer to who is in the chat and the upload (turns after the answer: %i)',
        async (turns) => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            await bridge.onEvent(invite());
            const real = (bridge as any).isOnlyTheTwoOf.bind(bridge);
            let calls = 0;
            (bridge as any).isOnlyTheTwoOf = async (...args: unknown[]) => {
                // the first answer is for the check before the lookup; the next ones are asked right before each upload
                if (++calls < 2) return real(...args);
                // the Brick is deleted right after this answer is given: 0 turns lands before the check ends (caught by it), 1 turn lands between the end of the check and the upload
                // (a later turn would be after the upload has begun, which nothing can undo)
                let later: Promise<void> = Promise.resolve();
                for (let turn = 0; turn < turns; turn++) later = later.then(() => undefined);
                void later.then(() => (bridge as any).purgedBots.add(BOT));
                return true;
            };
            await bridge.onEvent(message('lamps?'));
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect(client.uploadMedia).not.toHaveBeenCalled();
        }
    );

    it("puts nothing in the chat's media once the Brick is being deleted", async () => {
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
        expect(pictureEvents()).toHaveLength(0);
    });

    it('sends no event when a third person joined the chat before it (the pictures would show them what the reply was about)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        // the homeserver now lists a third member; the bridge was not told by an event
        found.before = () => client.getJoinedMembers.mockResolvedValue([ALICE, BOT_USER, BOB]);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            // the pictures were found, but none was stored (the chat is no longer theirs alone): the run ends with its report
            await vi.waitFor(() =>
                expect(log.mock.calls.map((call) => String(call[0])).some((line) => line.startsWith('[ReplyCards] pictures wanted=') && line.includes('picture_refused:not_stored=2'))).toBe(true)
            );
        } finally {
            found.before = undefined;
            log.mockRestore();
        }
        expect(pictureEvents()).toHaveLength(0);
        // and nothing was uploaded for them either: the members are asked again right before each upload
        expect(client.uploadMedia).not.toHaveBeenCalled();
    });

    it('counts the first look at who is in the chat in the one picture budget: a slow answer ends the picture work with no lookup, no upload and no event', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 300;
        const real = (bridge as any).isOnlyTheTwoOf.bind(bridge);
        (bridge as any).isOnlyTheTwoOf = async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, 1_200));
            return real(...args);
        };
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] picture_refused:budget')).toBe(true));
            // the late answer changes nothing
            await new Promise((resolve) => setTimeout(resolve, 1_300));
        } finally {
            log.mockRestore();
        }
        expect(found.runs).toBe(0);
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
        // the words went out first and are untouched
        expect(cardSends()).toHaveLength(1);
    });

    it('counts the last look at who is in the chat in the same budget: if it is not answered in time, the stored pictures are not sent', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        // Roomy on purpose: the uploads before the last look get what is left of it, and on a busy runner a stall of a second or two
        // used to leave them nothing, so no picture was stored and the last look was never reached
        (bridge as any).cardPicturesBudgetMs = 6_000;
        const real = (bridge as any).isOnlyTheTwoOf.bind(bridge);
        let calls = 0;
        (bridge as any).isOnlyTheTwoOf = async (...args: unknown[]) => {
            // the first look, and the one before each upload, are quick; the last one, right before the event, is not
            if (++calls <= 3) return real(...args);
            await new Promise((resolve) => setTimeout(resolve, 7_500));
            return real(...args);
        };
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] picture_refused:budget')).toBe(true), { timeout: 8_000 });
            await new Promise((resolve) => setTimeout(resolve, 2_000));
        } finally {
            log.mockRestore();
        }
        expect(calls).toBe(4);
        expect(client.uploadMedia).toHaveBeenCalledTimes(2);
        expect(pictureEvents()).toHaveLength(0);
    }, 20_000);

    it('sends no event when someone joined after the pictures were stored and before the event went out', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        let calls = 0;
        const real = (bridge as any).isOnlyTheTwoOf.bind(bridge);
        // The chat stays theirs alone for every look made before the event: the first one, and one right before each of the two uploads. A third member is
        // reported only by the LAST look, right before the event (so this test fails if that look is removed)
        (bridge as any).isOnlyTheTwoOf = async (...args: unknown[]) => (++calls >= 4 ? false : real(...args));
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(calls).toBe(4));
        await new Promise((resolve) => setTimeout(resolve, 100));
        // both pictures were stored, and no event went out for them
        expect(client.uploadMedia).toHaveBeenCalledTimes(2);
        expect(pictureEvents()).toHaveLength(0);
    });

    it('puts no card in the words when the bridge learned of a third member while the reply was made: the words go as they were, with no card and no pictures', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        client.sendText.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        // the bridge is told of a member (an event came) while the model answers
        deps.reply.mockImplementation(async () => {
            (bridge as any).roomMembers.set(ROOM, new Set([ALICE, BOT_USER, BOB]));
            return { text: built.reply.body, media: [], cards: { blocks: built.reply.blocks, wanted } };
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await new Promise((resolve) => setTimeout(resolve, 200));
            expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] card_dropped:chat_not_theirs')).toBe(true);
        } finally {
            log.mockRestore();
        }
        expect(cardSends()).toHaveLength(0);
        const said = [...client.sendText.mock.calls.map((call: any[]) => call[2]), ...client.sendMessage.mock.calls.map((call: any[]) => call[2]?.body)];
        expect(said).toContain(built.reply.body);
        expect(found.runs).toBe(0);
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
    });

    it('cancels the read of who is in the chat when the picture budget ends, and does not apply its late answer', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 300;
        let seen: AbortSignal | undefined;
        // only the reads of the picture work carry a signal; theirs is slow, and when it does answer it names a third member
        client.getJoinedMembers.mockImplementation(async (_user: string, _room: string, signal?: AbortSignal) => {
            if (!signal) return [ALICE, BOT_USER];
            seen = signal;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            return [ALICE, BOT_USER, BOB];
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] picture_refused:budget')).toBe(true));
            // the request was told to stop with the budget
            expect(seen?.aborted).toBe(true);
            // and the answer that comes after it is not applied to what the bridge knows of the room
            await new Promise((resolve) => setTimeout(resolve, 1_200));
        } finally {
            log.mockRestore();
        }
        expect([...((bridge as any).roomMembers.get(ROOM) ?? [])].sort()).toEqual([ALICE, BOT_USER].sort());
        expect(pictureEvents()).toHaveLength(0);
    });

    it('sends no picture event when the budget runs out after the uploads and before the request starts (nothing is asked of Matrix)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 2_000;
        // the picture event waits its turn behind other writing of the Brick (a profile write) for longer than what is left of the budget
        const real = (bridge as any).profileWriting.bind(bridge);
        let slowed = false;
        (bridge as any).profileWriting = async (botId: string, write: () => Promise<unknown>) => {
            if (client.uploadMedia.mock.calls.length > 0 && !slowed) {
                slowed = true;
                await new Promise((resolve) => setTimeout(resolve, 2_300));
            }
            return real(botId, write);
        };
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(slowed).toBe(true));
            await new Promise((resolve) => setTimeout(resolve, 2_500));
        } finally {
            log.mockRestore();
        }
        expect(client.uploadMedia).toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
        // and nothing was left in the list of requests Matrix may still take: none was made
        expect((bridge as any).unansweredPictures.get(ROOM)?.size ?? 0).toBe(0);
    });

    it('gives every read of who is in the chat, in the picture work, a signal, not yet stopped, while the work is in time', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        // whether each read was already stopped when it was made
        const reads: boolean[] = [];
        client.getJoinedMembers.mockImplementation(async (_user: string, _room: string, signal?: AbortSignal) => {
            if (signal) reads.push(signal.aborted);
            return [ALICE, BOT_USER];
        });
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(pictureEvents()).toHaveLength(1));
        // the first look, one before each of the two uploads, and the last one
        expect(reads).toHaveLength(4);
        expect(reads.some((stopped) => stopped)).toBe(false);
    });

    it("ends the read of who is in the chat that an upload waits for when the upload itself is stopped, which is before the whole budget ends", async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 1_600;
        const startedAt = { at: 0 };
        let calls = 0;
        let stoppedAfter = -1;
        // the reads before the cards were sent and the first look are answered at once; the read before the first upload never is, until it is told to stop
        client.getJoinedMembers.mockImplementation(async (_user: string, _room: string, signal?: AbortSignal) => {
            calls++;
            if (calls < 3) {
                if (calls === 2) startedAt.at = Date.now();
                return [ALICE, BOT_USER];
            }
            if (stoppedAfter < 0) {
                await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
                stoppedAfter = Date.now() - startedAt.at;
            }
            return [ALICE, BOT_USER];
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(stoppedAfter).toBeGreaterThanOrEqual(0), { timeout: 3_000 });
        } finally {
            log.mockRestore();
        }
        // stopped with the upload (the budget less what is kept for the last look), not left to run until the budget ends at 1,600 ms
        expect(stoppedAfter).toBeLessThan(1_450);
    });

    it('sends no picture event when the last look at the chat is answered after the budget ended but before the deadline timer ran (the signal has not fired yet)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 1_500;
        let calls = 0;
        let first = 0;
        // reads: before the words, the first look, one before each upload, the last look (the fifth): that one is answered late, in the same turn of the event loop as the
        // deadline's timer was due, so the budget's signal has not been aborted when the answer is used
        client.getJoinedMembers.mockImplementation(async () => {
            calls++;
            if (calls === 1) first = Date.now();
            if (calls === 5) while (Date.now() - first < 1_600);
            return [ALICE, BOT_USER];
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(5), { timeout: 4_000 });
            await new Promise((resolve) => setTimeout(resolve, 200));
        } finally {
            log.mockRestore();
        }
        expect(pictureEvents()).toHaveLength(0);
    });

    it('starts no upload when the look at the chat before it is answered after the budget ended but before the deadline timer ran', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 1_500;
        let calls = 0;
        let first = 0;
        // the third read is the one before the first upload
        client.getJoinedMembers.mockImplementation(async () => {
            calls++;
            if (calls === 1) first = Date.now();
            if (calls === 3) while (Date.now() - first < 1_600);
            return [ALICE, BOT_USER];
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(3), { timeout: 4_000 });
            await new Promise((resolve) => setTimeout(resolve, 300));
        } finally {
            log.mockRestore();
        }
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
    });

    it('starts no upload when the budget ends after the look at the chat was judged, in the turn of the event loop that carries its answer to the upload (check again before the request)', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 1_500;
        let calls = 0;
        let first = 0;
        let uploadRead = false;
        let spent = false;
        client.getJoinedMembers.mockImplementation(async () => {
            calls++;
            if (calls === 1) first = Date.now();
            // the third read is the one before the first upload
            if (calls === 3) uploadRead = true;
            return [ALICE, BOT_USER];
        });
        // the look judges time first and the chat last: this is the last thing it does, so the budget ends after the time was judged and before the upload callback goes on
        const real = (bridge as any).stillTheirs.bind(bridge);
        vi.spyOn(bridge as any, 'stillTheirs').mockImplementation((...args: unknown[]) => {
            if (uploadRead && !spent) {
                spent = true;
                while (Date.now() - first < 1_600);
            }
            return real(...args);
        });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(spent).toBe(true), { timeout: 4_000 });
            await new Promise((resolve) => setTimeout(resolve, 300));
        } finally {
            log.mockRestore();
        }
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
    });

    it('stops the picture event when the budget ends while it is on its way, and the words are untouched', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        (bridge as any).cardPicturesBudgetMs = 1_500;
        let given: AbortSignal | undefined;
        // sendEvent(user, room, type, content, txn, signal): this request never answers, it only ends when it is told to
        client.sendEvent.mockImplementation(
            (_user: string, _room: string, _type: string, _content: unknown, _txn: unknown, signal?: AbortSignal) =>
                new Promise((_resolve, reject) => {
                    given = signal;
                    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                })
        );
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(given).toBeInstanceOf(AbortSignal));
            expect(given?.aborted).toBe(false);
            await vi.waitFor(() => expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] picture_refused:update_failed')).toBe(true), { timeout: 2_500 });
            expect(given?.aborted).toBe(true);
        } finally {
            log.mockRestore();
        }
        expect(cardSends()).toHaveLength(1);
    });

    describe('a picture request that got no answer, and the clearing of the chat', () => {
        // The homeserver as a fake: a request cut off by the budget may still be taken, and then lands in the room's history a little later
        const LATE_MS = 120;
        const homeserver = (committed: Set<string>, behaviour: 'cut_off_but_taken' | 'cut_off' | 'answers') => {
            client.sendEvent.mockImplementation(
                (_user: string, _room: string, _type: string, _content: unknown, _txn: string, signal?: AbortSignal) =>
                    new Promise((resolve, reject) => {
                        if (behaviour === 'answers') {
                            committed.add('$pictures-answered');
                            return resolve('$pictures-answered');
                        }
                        signal?.addEventListener(
                            'abort',
                            () => {
                                if (behaviour === 'cut_off_but_taken') setTimeout(() => committed.add('$late-pictures'), LATE_MS);
                                reject(new Error('aborted'));
                            },
                            { once: true }
                        );
                    })
            );
            // The room's history, newest first: the Brick's words and whatever the homeserver has taken so far
            client.getMessagesPage.mockImplementation(async () => ({
                events: [
                    ...[...committed].map((id) => ({ event_id: id, sender: BOT_USER, type: 'app.universe.card_pictures', content: {} })),
                    { event_id: '$words', sender: BOT_USER, type: 'm.room.message', content: { body: 'words' } },
                ],
                end: undefined,
            }));
        };
        const run = async (behaviour: 'cut_off_but_taken' | 'cut_off' | 'answers') => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            const committed = new Set<string>();
            homeserver(committed, behaviour);
            await bridge.onEvent(invite());
            (bridge as any).cardPicturesBudgetMs = 1_500;
            (bridge as any).pictureSettleMs = 400;
            // the bridge has been running for a long while (the wait for a bridge that has just started is tested apart)
            (bridge as any).bootedAt = 0;
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            try {
                await bridge.onEvent(message('lamps?'));
                await vi.waitFor(() => expect(client.sendEvent).toHaveBeenCalled());
                if (behaviour !== 'answers') {
                    await vi.waitFor(() => expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] picture_refused:update_failed')).toBe(true), { timeout: 2_500 });
                } else {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
            } finally {
                log.mockRestore();
            }
            return committed;
        };

        it('waits for the request before it reads the history, so what the request made late is redacted with the words (nothing is sent again)', async () => {
            await run('cut_off_but_taken');
            expect(client.sendEvent).toHaveBeenCalledTimes(1);
            const started = Date.now();
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            // The wait was kept (the request ended well under 400 ms ago) and the history read after it holds the late event
            expect(Date.now() - started).toBeGreaterThanOrEqual(150);
            expect(client.sendEvent).toHaveBeenCalledTimes(1);
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$late-pictures', 'purge-$late-pictures', 'Brick deleted');
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$words', 'purge-$words', 'Brick deleted');
            expect(client.leaveRoom).toHaveBeenCalled();
        });

        it('sends no event while the chat is cleared when the request was never taken: the words go and the Brick leaves', async () => {
            await run('cut_off');
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(client.sendEvent).toHaveBeenCalledTimes(1);
            expect(client.redactEvent).toHaveBeenCalledTimes(1);
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$words', 'purge-$words', 'Brick deleted');
            expect(client.leaveRoom).toHaveBeenCalled();
            // Forgotten after the wait: a second clearing does not wait again
            const started = Date.now();
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(Date.now() - started).toBeLessThan(200);
        });

        it('waits for nothing and sends nothing for a request that was answered', async () => {
            await run('answers');
            (bridge as any).pictureSettleMs = 5_000;
            const started = Date.now();
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(Date.now() - started).toBeLessThan(1_000);
            expect(client.sendEvent).toHaveBeenCalledTimes(1);
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$pictures-answered', 'purge-$pictures-answered', 'Brick deleted');
        });

        it('waits for nothing for a request Matrix refused (a 4xx: nothing was taken)', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            client.sendEvent.mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
            await bridge.onEvent(invite());
            (bridge as any).pictureSettleMs = 5_000;
            (bridge as any).bootedAt = 0;
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            try {
                await bridge.onEvent(message('lamps?'));
                await vi.waitFor(() => expect(log.mock.calls.some((call) => String(call[0]) === '[ReplyCards] picture_refused:update_failed')).toBe(true));
            } finally {
                log.mockRestore();
            }
            expect((bridge as any).unansweredPictures.size).toBe(0);
            const started = Date.now();
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(Date.now() - started).toBeLessThan(1_000);
            expect(client.sendEvent).toHaveBeenCalledTimes(1);
        });

        it('removes the words even when the history read fails once: the wait is not asked for again by the next try', async () => {
            await run('cut_off');
            const page = client.getMessagesPage.getMockImplementation()!;
            client.getMessagesPage.mockRejectedValueOnce(new Error('down'));
            await expect((bridge as any).purgeRoom(BOT, BOT_USER, ROOM)).rejects.toThrow('down');
            client.getMessagesPage.mockImplementation(page);
            const started = Date.now();
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(Date.now() - started).toBeLessThan(200);
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$words', 'purge-$words', 'Brick deleted');
        });

        describe('the written-down requests are never dropped to admit another', () => {
            const skipped = (lines: string[]) => lines.includes('[ReplyCards] picture_skipped:unanswered_limit');
            // A request that ended with no answer, written down as the bridge does it
            const unanswered = (room: string, txn: string) => {
                expect((bridge as any).reservePicture(room, txn)).toBe(true);
                (bridge as any).endedPicture(room, txn);
            };
            const tryOne = async () => {
                found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
                client.sendMessage.mockResolvedValue('$words');
                await bridge.onEvent(invite());
                const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
                try {
                    await bridge.onEvent(message('lamps?'));
                    await new Promise((resolve) => setTimeout(resolve, 400));
                    return log.mock.calls.map((call) => String(call[0]));
                } finally {
                    log.mockRestore();
                }
            };

            it('with sixteen open in the room no picture event is sent, and all sixteen stay', async () => {
                (bridge as any).pictureSettleMs = 60_000;
                for (let i = 0; i < 16; i++) unanswered(ROOM, `txn-${i}`);
                const lines = await tryOne();
                expect(skipped(lines)).toBe(true);
                expect(client.sendEvent).not.toHaveBeenCalled();
                expect([...(bridge as any).unansweredPictures.get(ROOM).keys()]).toEqual(Array.from({ length: 16 }, (_, i) => `txn-${i}`));
            });

            it('with 500 rooms open no picture event is sent for another room, and none is forgotten', async () => {
                (bridge as any).pictureSettleMs = 60_000;
                for (let i = 0; i < 500; i++) unanswered(`!other${i}:matrix.test`, 'txn');
                const lines = await tryOne();
                expect(skipped(lines)).toBe(true);
                expect(client.sendEvent).not.toHaveBeenCalled();
                expect((bridge as any).unansweredPictures.size).toBe(500);
                expect((bridge as any).unansweredPictures.has('!other0:matrix.test')).toBe(true);
            });

            it('requests whose wait is over are forgotten, and the picture event goes', async () => {
                (bridge as any).pictureSettleMs = 50;
                for (let i = 0; i < 16; i++) unanswered(ROOM, `txn-${i}`);
                for (let i = 0; i < 499; i++) unanswered(`!other${i}:matrix.test`, 'txn');
                await new Promise((resolve) => setTimeout(resolve, 80));
                const lines = await tryOne();
                expect(skipped(lines)).toBe(false);
                expect(client.sendEvent).toHaveBeenCalledTimes(1);
                expect((bridge as any).unansweredPictures.has(ROOM)).toBe(false);
            });

            it('requests that overlap take their places before they start: with 15 open and two sent together, only one goes', async () => {
                (bridge as any).pictureSettleMs = 60_000;
                for (let i = 0; i < 15; i++) unanswered(ROOM, `txn-${i}`);
                // neither answers until it is told to end
                client.sendEvent.mockImplementation(
                    (_user: string, _room: string, _type: string, _content: unknown, _txn: string, signal?: AbortSignal) =>
                        new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
                );
                const stop = new AbortController();
                const guard = { signal: stop.signal, still: () => true };
                const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
                let lines: string[] = [];
                try {
                    const first = (bridge as any).sendPicturesEvent(BOT, BOT_USER, ROOM, {}, guard).catch(() => undefined);
                    const second = await (bridge as any).sendPicturesEvent(BOT, BOT_USER, ROOM, {}, guard);
                    expect(second).toBeUndefined();
                    lines = log.mock.calls.map((call) => String(call[0]));
                    stop.abort();
                    await first;
                } finally {
                    log.mockRestore();
                }
                expect(skipped(lines)).toBe(true);
                expect(client.sendEvent).toHaveBeenCalledTimes(1);
                // the one that was cut off keeps its place, so the room holds 16 and not 17
                expect((bridge as any).unansweredPictures.get(ROOM).size).toBe(16);
            });
        });

        it('a bridge that has just started waits too: a request an earlier process left under way has no record', async () => {
            const committed = new Set<string>();
            homeserver(committed, 'cut_off');
            await bridge.onEvent(invite());
            (bridge as any).pictureSettleMs = 400;
            (bridge as any).bootedAt = Date.now();
            // the earlier process's request lands in the history a little later
            setTimeout(() => committed.add('$late-pictures'), 150);
            const started = Date.now();
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(Date.now() - started).toBeGreaterThanOrEqual(300);
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$late-pictures', 'purge-$late-pictures', 'Brick deleted');
        });

        it('looks at the newest events once more right before the Brick leaves: an event the homeserver took while the history was read is redacted too', async () => {
            (bridge as any).bootedAt = 0;
            let reads = 0;
            client.getMessagesPage.mockImplementation(async () => {
                reads++;
                // the first read (the walk down the history) holds only the words; the late event is there by the last look
                return {
                    events: [
                        ...(reads > 1 ? [{ event_id: '$late-pictures', sender: BOT_USER, type: 'app.universe.card_pictures', content: {} }] : []),
                        { event_id: '$words', sender: BOT_USER, type: 'm.room.message', content: { body: 'words' } },
                    ],
                    end: undefined,
                };
            });
            await bridge.onEvent(invite());
            await (bridge as any).purgeRoom(BOT, BOT_USER, ROOM);
            expect(client.redactEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$late-pictures', 'purge-$late-pictures', 'Brick deleted');
            // nothing is redacted twice
            const ids = client.redactEvent.mock.calls.map((call: any[]) => call[2]);
            expect(ids.filter((id: string) => id === '$words')).toHaveLength(1);
            expect(client.leaveRoom).toHaveBeenCalled();
        });
    });

    it('asks once more whether the chat is theirs as the picture request starts: a join recorded after the last look and before the request stops it', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        const real = (bridge as any).isOnlyTheTwoOf.bind(bridge);
        const say = (bridge as any).say.bind(bridge);
        let calls = 0;
        let lastLookDone = false;
        (bridge as any).isOnlyTheTwoOf = async (...args: unknown[]) => {
            const answer = await real(...args);
            if (++calls === 4) lastLookDone = true;
            return answer;
        };
        // the send of the picture event is the first send after the last look: the bridge is told of a third member just before it begins
        (bridge as any).say = (botId: string, send: () => Promise<unknown>) => {
            if (lastLookDone) (bridge as any).roomMembers.set(ROOM, new Set([ALICE, BOT_USER, BOB]));
            return say(botId, send);
        };
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(lastLookDone).toBe(true));
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(client.uploadMedia).toHaveBeenCalledTimes(2);
        expect(pictureEvents()).toHaveLength(0);
    });

    it('sends no event once the clearing of the chat has begun, even if that clearing failed and released its gate (the chat still looks theirs alone)', async () => {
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
        expect(pictureEvents()).toHaveLength(0);
    });

    it('looks for nothing and sends nothing when no item of the card wants a picture (the words and the tiles are the whole reply)', async () => {
        deps.reply.mockResolvedValue({ text: built.reply.body, media: [], cards: { blocks: built.reply.blocks, wanted: [] } });
        client.sendMessage.mockResolvedValue('$words');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(cardSends()).toHaveLength(1);
        expect(found.runs).toBe(0);
        expect(client.uploadMedia).not.toHaveBeenCalled();
        expect(pictureEvents()).toHaveLength(0);
    });

    it('counts pictures that were stored but never used by an event, with the reason only', async () => {
        found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
        client.sendMessage.mockResolvedValue('$words');
        // the event is refused (the chat was cleared meanwhile: nothing comes back)
        client.sendEvent.mockResolvedValue(undefined);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        await vi.waitFor(() => expect(log.mock.calls.map((call) => String(call[0]))).toContain('[ReplyCards] picture_unused:event_suppressed=2'));
        log.mockRestore();
    });

    describe("a reply made from someone's files", () => {
        const withNotes = () =>
            deps.reply.mockResolvedValue({
                text: built.reply.body,
                media: [],
                usedReviewNotes: true,
                cards: { blocks: built.reply.blocks, wanted },
            });

        it('gets no pictures event at all: its words are for who they were meant for, and a join not yet seen cannot be ruled out', async () => {
            withNotes();
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await new Promise((resolve) => setTimeout(resolve, 150));
            // the words and the tiles went; no pictures were even looked for or stored
            expect(cardSends()).toHaveLength(1);
            expect(client.uploadMedia).not.toHaveBeenCalled();
            expect(pictureEvents()).toHaveLength(0);
        });

        it('and the same reply without files still gets its pictures', async () => {
            found.answers = [{ thumbnail: thumb }, { thumbnail: thumb }];
            client.sendMessage.mockResolvedValue('$words');
            await bridge.onEvent(invite());
            await bridge.onEvent(message('lamps?'));
            await vi.waitFor(() => expect(pictureEvents()).toHaveLength(1));
        });
    });
});
