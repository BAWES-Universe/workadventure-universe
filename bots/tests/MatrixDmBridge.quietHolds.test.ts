/**
 * Review round on game #2343 (CodeRabbit 6429463404): the bridge's side of the held-check notices. Each test fails without the fix it names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge, SOMEONE_JOINED_REVIEW_LINE } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { buildReplyBlocks, parseReplyBlocks, type ReplyCard } from '../../libs/shared-utils/src/ReplyCards';
import { lampShortlist } from '../../libs/shared-utils/src/ReplyCards/fixtures';

const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as-secret', hsToken: 'hs-secret' };
const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

const invite = (): MatrixEvent => ({
    type: 'm.room.member',
    room_id: ROOM,
    sender: ALICE,
    event_id: '$invite',
    state_key: BOT_USER,
    content: { membership: 'invite', is_direct: true },
});
const message = (body: string): MatrixEvent => ({
    type: 'm.room.message',
    room_id: ROOM,
    sender: ALICE,
    event_id: `$m${Math.random()}`,
    content: { msgtype: 'm.text', body },
});

describe('held-check notices in a Brick’s direct chat', () => {
    let client: any;
    let deps: any;
    let bridge: MatrixDmBridge;
    const finish = vi.fn(async (_sent: boolean) => undefined);
    const take = vi.fn(async (_chat: unknown) => ({ line: 'At 2:10 AM I had to pause checks, so I didn’t wake you. ', finish }));

    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        finish.mockClear();
        take.mockClear();
        const rooms = new Map<string, string>();
        const roomsOf = new Map<string, string>();
        client = {
            ensureRegistered: vi.fn(async () => undefined),
            setDisplayName: vi.fn(async () => undefined),
            getDisplayName: vi.fn(async (): Promise<string | null> => 'Nora'),
            joinRoom: vi.fn(async () => undefined),
            leaveRoom: vi.fn(async () => undefined),
            sendText: vi.fn(async () => '$words'),
            sendMessage: vi.fn(async () => '$held'),
            setTyping: vi.fn(async () => undefined),
            getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
            getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
        };
        deps = {
            getBotConfig: vi.fn(
                async () => ({ botId: BOT, name: 'Nora', enabled: true, aiProviderRef: 'p', brick: { ownerId: 'owner', isDefault: false } } as never)
            ),
            checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
            reply: vi.fn(async () => ({ text: 'Hello Alice!', media: [] })),
            quietHolds: { take },
            heldQuestion: vi.fn(async () => undefined),
            rooms: {
                rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
                getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
                forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
                rememberDmRoomOf: vi.fn(async (b: string, u: string, r: string) => void roomsOf.set(`${b}|${u}`, r)),
                getDmRoomOf: vi.fn(async (b: string, u: string) => roomsOf.get(`${b}|${u}`) ?? null),
                forgetDmRoomOf: vi.fn(
                    async (b: string, u: string, r?: string) =>
                        void (r === undefined || roomsOf.get(`${b}|${u}`) === r ? roomsOf.delete(`${b}|${u}`) : undefined)
                ),
            },
        };
        bridge = new MatrixDmBridge(config, client as never, deps);
    });
    afterEach(() => vi.restoreAllMocks());

    it('keeps the proof that a held question was answered (finding 1)', async () => {
        deps.heldQuestion = vi.fn(async () => 'My checks used up their share of Universe AI. I’ll try again at 5:49 PM.');
        bridge = new MatrixDmBridge(config, client as never, deps);
        const hooks = { paid: vi.fn(async () => undefined), answered: vi.fn(async () => undefined), durable: true };
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'), hooks);
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(deps.reply).not.toHaveBeenCalled();
        expect(hooks.answered).toHaveBeenCalledWith('$held');
    });

    it('proves nothing when the held answer was never sent (finding 1)', async () => {
        deps.heldQuestion = vi.fn(async () => 'My checks used up their share of Universe AI.');
        client.sendMessage = vi.fn(async () => undefined);
        bridge = new MatrixDmBridge(config, client as never, deps);
        const hooks = { paid: vi.fn(async () => undefined), answered: vi.fn(async () => undefined), durable: true };
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'), hooks);
        expect(hooks.answered).not.toHaveBeenCalled();
    });

    it('puts the summary line in the words and retires it once they went', async () => {
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'));
        expect(client.sendText.mock.calls[0][2]).toBe('At 2:10 AM I had to pause checks, so I didn’t wake you. Hello Alice!');
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(true);
    });

    it('gives the summary back when the words fail to send (finding 2)', async () => {
        client.sendText = vi.fn().mockRejectedValueOnce(new Error('Matrix is down')).mockResolvedValue('$sorry');
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'));
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('asks the shared store for the line before anything is paid for, never between the reply and its send (round 5, architecture 4)', async () => {
        const order: string[] = [];
        // From the moment the reply is made the shared store no longer answers: a worker stopped waiting for it would lose the reply
        let made = false;
        take.mockImplementationOnce(async () => {
            order.push('take');
            return made ? new Promise<never>(() => undefined) : { line: 'A line. ', finish };
        });
        deps.reply = vi.fn(async () => {
            order.push('reply');
            made = true;
            return { text: 'Hello Alice!', media: [] };
        });
        client.sendText = vi.fn(async () => {
            order.push('send');
            return '$words';
        });
        bridge = new MatrixDmBridge(config, client as never, deps);
        const hooks = { paid: vi.fn(async () => void order.push('paid')), answered: vi.fn(async () => undefined), durable: true };
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'), hooks);
        expect(order).toEqual(['take', 'paid', 'reply', 'send']);
        expect(client.sendText.mock.calls[0][2]).toBe('A line. Hello Alice!');
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(true);
    });

    it('sends a finished reply without the line when the homeserver is slow to say who is in the room, and gives the line back afterwards (round 5, architecture 4)', async () => {
        // The store is slow to take the line back too: the words must not wait for that either
        let release: () => void = () => undefined;
        finish.mockImplementationOnce(() => new Promise<undefined>((resolve) => (release = () => resolve(undefined))));
        deps.reply = vi.fn(async () => {
            client.getJoinedMembers = vi.fn(() => new Promise<string[]>(() => undefined));
            return { text: 'Hello Alice!', media: [] };
        });
        await bridge.onEvent(invite());
        const turn = bridge.onEvent(message('hello'));
        await vi.waitFor(() => expect(client.sendText).toHaveBeenCalled(), { timeout: 3000 });
        expect(client.sendText.mock.calls[0][2]).toBe('Hello Alice!');
        await vi.waitFor(() => expect(finish).toHaveBeenCalledWith(false));
        release();
        await turn;
        expect(finish).toHaveBeenCalledTimes(1);
    });

    it('gives the line back, once, when the turn ends with no words to carry it', async () => {
        deps.reply = vi.fn(async () => {
            throw new Error('the model failed');
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'));
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('does not retire the summary when the words that went are not the ones that carry it', async () => {
        // A review answer is held back when someone joined while it was made: its fixed line replaces the words, summary line and all
        const members = (bridge as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers;
        let text = '';
        const reply: Record<string, unknown> = { media: [], usedReviewNotes: true };
        Object.defineProperty(reply, 'text', {
            get: () => text,
            set: (value: string) => {
                text = value;
                // Someone joins right after the summary line is put in (and before the room is looked at again)
                members.get(ROOM)?.add(BOB);
            },
        });
        text = 'Notes of the file review';
        deps.reply = vi.fn(async () => reply);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('read my file'));
        expect(client.sendText.mock.calls.map((call: unknown[]) => call[2])).toContain(SOMEONE_JOINED_REVIEW_LINE);
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('keeps the cards of a reply when the summary line goes in front of the words', async () => {
        const bare = JSON.parse(JSON.stringify(lampShortlist)) as ReplyCard;
        if (bare.kind === 'shortlist') for (const item of bare.items) delete item.picture;
        const built = buildReplyBlocks([{ text: 'Three warm lamps.' }, { card: bare }]);
        if (!built.ok) throw new Error('fixture does not build');
        const wanted = [{ segment: 1, item: 0, title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' }];
        deps.reply = vi.fn(async () => ({ text: built.reply.body, media: [], cards: { blocks: built.reply.blocks, wanted } }));
        const pictures = vi
            .spyOn(bridge as unknown as { addCardPictures: (...args: unknown[]) => Promise<void> }, 'addCardPictures')
            .mockResolvedValue(undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        const sent = client.sendMessage.mock.calls.map((call: unknown[]) => call[2] as Record<string, unknown>).find((content) => content['universe.blocks']);
        expect(sent).toBeDefined();
        const body = String(sent!.body);
        expect(body.startsWith('At 2:10 AM I had to pause checks')).toBe(true);
        // The same reading the game does: every piece found, a card drawn, nothing dropped
        const read = parseReplyBlocks(body, sent!['universe.blocks']);
        expect(read.dropped).toEqual([]);
        expect(read.hasCards).toBe(true);
        // The picture for the lamp is looked for at the card's new place
        expect(pictures).toHaveBeenCalledTimes(1);
        const cards = pictures.mock.calls[0][8] as { wanted: { segment: number }[] };
        expect(cards.wanted.map((one) => one.segment)).toEqual([2]);
        expect(finish).toHaveBeenCalledWith(true);
    });

    it('leaves the summary line for the next answer when it alone would push the cards over their size limit (round 4)', async () => {
        const bare = JSON.parse(JSON.stringify(lampShortlist)) as ReplyCard;
        if (bare.kind === 'shortlist') for (const item of bare.items) delete item.picture;
        const sizeOf = (text: string) => {
            const built = buildReplyBlocks([{ text }, { card: bare }]);
            if (!built.ok) throw new Error('fixture does not build');
            return built.reply;
        };
        // Words that fill the body up to 10 bytes under the limit: the line (about 60 bytes) is what would tip it over
        const limit = 16000;
        let pad = 'x'.repeat(limit - 10 - Buffer.byteLength(sizeOf('').body));
        let reply = sizeOf(pad);
        pad = pad.slice(0, pad.length - (Buffer.byteLength(reply.body) - (limit - 10)));
        reply = sizeOf(pad);
        expect(Buffer.byteLength(reply.body)).toBe(limit - 10);
        expect(parseReplyBlocks(reply.body, reply.blocks).hasCards).toBe(true);
        const wanted = [{ segment: 1, item: 0, title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' }];
        deps.reply = vi.fn(async () => ({ text: reply.body, media: [], cards: { blocks: reply.blocks, wanted } }));
        vi.spyOn(bridge as unknown as { addCardPictures: (...args: unknown[]) => Promise<void> }, 'addCardPictures').mockResolvedValue(undefined);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        const sent = client.sendMessage.mock.calls.map((call: unknown[]) => call[2] as Record<string, unknown>).find((content) => content['universe.blocks']);
        // The cards still go, without the line; the line is given back, once
        expect(sent).toBeDefined();
        expect(String(sent!.body)).not.toContain('pause checks');
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(false);
    });

    /** Someone joins at the homeserver while the answer is being made; the bridge is not told (no join event has reached it). */
    const someoneJoinsUnseen = () => {
        client.getJoinedMembers = vi.fn(async () => [ALICE, BOT_USER, BOB]);
    };

    it('does not put the summary line into a room the homeserver says someone has joined, though the bridge has not heard of it yet (architecture A)', async () => {
        deps.reply = vi.fn(async () => {
            someoneJoinsUnseen();
            return { text: 'Hello Alice!', media: [] };
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'));
        expect(deps.reply).toHaveBeenCalledTimes(1);
        const said = client.sendText.mock.calls.map((call: unknown[]) => call[2]).join('\n');
        expect(said).toContain('Hello Alice!');
        expect(said).not.toContain('pause checks');
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('leaves the summary for the next answer when the room cannot be read just now (architecture A)', async () => {
        deps.reply = vi.fn(async () => {
            client.getJoinedMembers = vi.fn(async () => Promise.reject(new Error('homeserver unreachable')));
            return { text: 'Hello Alice!', media: [] };
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'));
        expect(deps.reply).toHaveBeenCalledTimes(1);
        expect(client.sendText.mock.calls.map((call: unknown[]) => call[2]).join('\n')).not.toContain('pause checks');
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('does not say the usage or the next time into a room someone has just joined (architecture A)', async () => {
        deps.heldQuestion = vi.fn(async () => {
            someoneJoinsUnseen();
            return 'My checks used up their share of Universe AI. I’ll try again at 5:49 PM.';
        });
        bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'));
        const sent = [...client.sendMessage.mock.calls, ...client.sendText.mock.calls].map((call: unknown[]) => JSON.stringify(call[2]));
        expect(sent.join('\n')).not.toContain('share of Universe AI');
    });

    it('keeps the proof that the person was answered before it settles the summary line (architecture C)', async () => {
        const order: string[] = [];
        finish.mockImplementationOnce(async () => void order.push('finish'));
        const hooks = { paid: vi.fn(async () => undefined), answered: vi.fn(async () => void order.push('answered')), durable: true };
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hello'), hooks);
        expect(order).toEqual(['answered', 'finish']);
    });

    it('confirms the notes to the Universe team before the summary line is settled (architecture 1)', async () => {
        let release: () => void = () => undefined;
        finish.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
        const reportsDelivered = vi.fn();
        const note = { kind: 'report', id: 'n1', key: 'k1', noteKind: 'idea', area: 'chat', title: 'A note', failure: undefined, retried: false, sentAt: 1 };
        deps.reply = vi.fn(async () => ({ text: 'Hello Alice!', media: [], bricks: [note], reportsDelivered }));
        await bridge.onEvent(invite());
        const done = bridge.onEvent(message('hello'));
        await vi.waitFor(() => expect(reportsDelivered).toHaveBeenCalled());
        expect(finish).toHaveBeenCalledWith(true);
        release();
        await done;
    });

    it('still gives the ordinary answer when the room changes during the held-check lookup (architecture 3)', async () => {
        deps.heldQuestion = vi.fn(async () => {
            // A join reaches the bridge while Orbit is being asked
            (bridge as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.get(ROOM)?.add(BOB);
            return 'My checks used up their share of Universe AI. I’ll try again at 5:49 PM.';
        });
        bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'));
        const sent = [...client.sendMessage.mock.calls, ...client.sendText.mock.calls].map((call: unknown[]) => JSON.stringify(call[2]));
        expect(sent.join('\n')).not.toContain('share of Universe AI');
        expect(deps.reply).toHaveBeenCalledTimes(1);
    });

    it('keeps the summary for the next answer when the reply is the fixed "what I can do", whose words the game replaces (round 6)', async () => {
        deps.reply = vi.fn(async () => ({ text: 'A few things I could take off your plate.', media: [], ideas: true }));
        await bridge.onEvent(invite());
        await bridge.onEvent(message('what can you do?'));
        const sent = client.sendMessage.mock.calls.map((call: unknown[]) => (call[2] as { body?: string }).body);
        expect(sent).toEqual(['A few things I could take off your plate.']);
        expect(finish).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('hands a held question and the answer that went to the chat’s memory (round 6)', async () => {
        deps.heldQuestion = vi.fn(async () => 'My checks used up their share of Universe AI.');
        deps.keepExchange = vi.fn();
        bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'));
        expect(deps.keepExchange).toHaveBeenCalledWith(BOT, expect.objectContaining({ matrixUserId: ALICE }), 'why didn’t it run?', 'My checks used up their share of Universe AI.');
        // An answer that never went is not something they were told
        deps.keepExchange.mockClear();
        client.sendMessage.mockResolvedValue(undefined);
        await bridge.onEvent(message('why didn’t it run?'));
        expect(deps.keepExchange).not.toHaveBeenCalled();
    });

    it('keeps the cards when the line ends in the blank line it is now given (round 6)', async () => {
        take.mockResolvedValueOnce({ line: 'At 2:10 AM I had to pause checks, so I didn’t wake you.\n\n', finish });
        const bare = JSON.parse(JSON.stringify(lampShortlist)) as ReplyCard;
        if (bare.kind === 'shortlist') for (const item of bare.items) delete item.picture;
        const built = buildReplyBlocks([{ text: '- Three warm lamps.' }, { card: bare }]);
        if (!built.ok) throw new Error('fixture does not build');
        deps.reply = vi.fn(async () => ({ text: built.reply.body, media: [], cards: { blocks: built.reply.blocks, wanted: [] } }));
        await bridge.onEvent(invite());
        await bridge.onEvent(message('lamps?'));
        const sent = client.sendMessage.mock.calls.map((call: unknown[]) => call[2] as Record<string, unknown>).find((content) => content['universe.blocks']);
        const body = String(sent?.body);
        expect(body).toContain('wake you.\n\n- Three warm lamps.');
        const read = parseReplyBlocks(body, sent?.['universe.blocks']);
        expect(read.dropped).toEqual([]);
        expect(read.hasCards).toBe(true);
    });
});
