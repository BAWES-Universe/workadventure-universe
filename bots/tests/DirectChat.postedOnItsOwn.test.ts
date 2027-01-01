/**
 * What a Brick posts on its own in a person's direct chat (a reminder, a goal's news, a finished job) is part of its conversation
 * with them. Without it, their answer is read against whatever was talked about before: an AliExpress reminder answered with
 * "it arrived" was taken to be about a newsletter discussed earlier.
 */
import { describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { BrickRunner, type BrickRunnerApi, type DueRun } from '../server/BrickRunner';
import { DmReplyService } from '../server/DmReplyService';
import { ConversationMemory } from '../memory/ConversationMemory';
import { PersistentMemory } from '../memory/PersistentMemory';

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const BRICK_USER = `@bot_${BRICK}:matrix.test`;
const SARA = '@sara:matrix.test';
const ROOM = '!dm:matrix.test';
const sara = { matrixUserId: SARA, uuid: 'sara-uuid', name: 'Sara', isGuest: false };
const REMINDER = 'Reminder: Check the parcel order 8217 status';

function service(memory = new ConversationMemory()) {
    const asked: { message: string; context: string }[] = [];
    let release: (() => void) | undefined;
    let hold: Promise<void> | undefined;
    const dm = Object.create(DmReplyService.prototype) as DmReplyService;
    Object.assign(dm, {
        queues: new Map(),
        waiting: new Map(),
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BRICK]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BRICK, name: 'Brick', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => true,
        aiService: {
            generateBotResponseStream: vi.fn(async function* (...args: unknown[]) {
                asked.push({ message: String(args[2]), context: String(args[6]) });
                await hold;
                yield { content: 'Noted.', done: true };
            }),
            botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
            readCharsFor: () => 50_000,
        },
        conversationMemory: memory,
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
    });
    const say = async (text: string) => {
        const reply = await dm.reply(BRICK, sara, text, [], { roomId: ROOM });
        reply?.keep?.('$reply');
        return reply;
    };
    const lines = () => memory.getMemory(BRICK, dm.playerIdFor(SARA))?.conversationHistory.map((line) => `${line.sender}: ${line.message}`) ?? [];
    const stopAnswering = () => {
        hold = new Promise<void>((resolve) => (release = resolve));
    };
    const carryOn = () => {
        release?.();
        hold = undefined;
    };
    return { dm, memory, asked, say, lines, stopAnswering, carryOn };
}

function chat(dm: DmReplyService) {
    let sent = 0;
    const client = {
        sendMessage: vi.fn(async () => `$posted-${++sent}`),
        getJoinedMembers: vi.fn(async () => [SARA, BRICK_USER]),
        getEvent: vi.fn(async () => ({ content: { body: 'One parcel left the shop.' } })),
    };
    const deps: any = {
        getBotConfig: async () => ({ botId: BRICK, name: 'Brick', enabled: true }),
        checkAccess: async () => ({ allowed: true, reason: null, user: { uuid: sara.uuid, name: sara.name, isGuest: false } }),
        reply: vi.fn(),
        keepPosted: vi.fn((...args: Parameters<DmReplyService['keepPosted']>) => dm.keepPosted(...args)),
        rooms: {
            rememberDmRoom: async () => undefined,
            getDmRoomBot: async () => BRICK,
            forgetDmRoom: async () => undefined,
            rememberDmRoomOf: async () => undefined,
            getDmRoomOf: async () => ROOM,
            forgetDmRoomOf: async () => undefined,
        },
    };
    const bridge = new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' }, client as never, deps);
    return { bridge, client, deps };
}

const reminder = {
    runId: 'run-1',
    itemId: 'item-1',
    brickId: BRICK,
    userId: sara.uuid,
    matrixUserId: SARA,
    kind: 'reminder',
    words: 'Check the parcel order 8217 status',
    timeZone: 'Asia/Kuwait',
    dueAt: '2026-12-27T06:00:00.000Z',
    late: false,
    attempt: 1,
    deliveredEventId: null,
} as unknown as DueRun;

describe('what a Brick posts on its own is part of the conversation', () => {
    it('leaves another Brick’s outcome to the hand-over, which writes it once and never after a Forget', async () => {
        const { dm } = service();
        const { bridge, deps } = chat(dm);
        await expect(bridge.speakInDirectChat(BRICK, SARA, 'Build Brick: the page is fine.', 'brick-work:job-1', { room: ROOM, work: 'job-1' })).resolves.toMatchObject({ ok: true });
        expect(deps.keepPosted).not.toHaveBeenCalled();
    });


    it('reads the answer to a reminder against the reminder, not against what was talked about before', async () => {
        const { dm, asked, say, lines } = service();
        await say('Here is issue 1821 of the newsletter');
        const { bridge } = chat(dm);
        const api = {
            claimDue: async () => ({ runs: [reminder], held: [] }),
            checkRun: async () => ({ ok: true }),
            keepDelivered: async () => true,
            report: async () => true,
        } as unknown as BrickRunnerApi;
        await new BrickRunner(api, {
            say: async (...args) => bridge.speakInDirectChat(...args) as Promise<{ ok: true; eventId: string }>,
        }).tick();

        await say('it arrived');

        const read = asked.at(-1)!.context;
        expect(read).toContain(`You: "${REMINDER}"`);
        expect(read.indexOf(REMINDER)).toBeGreaterThan(read.indexOf('issue 1821'));
        expect(lines().slice(-3)).toEqual([`bot: ${REMINDER}`, 'person: it arrived', 'bot: Noted.']);
    });

    it('keeps the post ahead of an answer to it that is written while an earlier reply is still going', async () => {
        const { dm, asked, say, stopAnswering, carryOn } = service();
        stopAnswering();
        const first = say('Look up the weather');
        await vi.waitFor(() => expect(asked).toHaveLength(1));
        // Words already waiting behind the reply in progress are answered without the post: they were sent before it
        const earlier = say('and tomorrow too');
        const { bridge } = chat(dm);
        await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1');
        const answer = say('it arrived');
        carryOn();
        await Promise.all([first, earlier, answer]);

        expect(asked.map((one) => one.message)).toEqual(['Look up the weather', 'and tomorrow too', 'it arrived']);
        expect(asked[1].context).not.toContain(REMINDER);
        expect(asked[2].context).toContain(REMINDER);
    });

    it('keeps one message once, and the words that are really in the chat when a run is tried again', async () => {
        const { dm, lines } = service();
        const { bridge, client, deps } = chat(dm);
        client.sendMessage.mockResolvedValue('$same');
        await bridge.speakInDirectChat(BRICK, SARA, 'Two parcels left the shop.', 'brick-run:run-1');
        await bridge.speakInDirectChat(BRICK, SARA, 'Two parcels left the shop.', 'brick-run:run-1', { again: true });
        expect(deps.keepPosted).toHaveBeenCalledTimes(1);

        // After a restart: Matrix keeps the first words of the transaction id, so those are what the person reads
        const restarted = chat(dm);
        await restarted.bridge.speakInDirectChat(BRICK, SARA, 'Three parcels left the shop.', 'brick-run:run-2', { again: true });
        expect(restarted.deps.keepPosted).toHaveBeenCalledWith(BRICK, expect.objectContaining({ uuid: sara.uuid }), 'One parcel left the shop.', expect.any(Number), '$posted-1');
        await vi.waitFor(() => expect(lines()).toEqual(['bot: Two parcels left the shop.', 'bot: One parcel left the shop.']));
    });

    it('keeps nothing for a message that did not go out', async () => {
        const { dm } = service();
        const { bridge, client, deps } = chat(dm);
        client.sendMessage.mockRejectedValueOnce(new Error('homeserver down'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1');
        expect(deps.keepPosted).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it('is not a talk with the person: their first words after it are still a first meeting', async () => {
        const { dm, memory, say } = service();
        await dm.keepPosted(BRICK, sara, REMINDER, Date.now(), '$reminder');
        const known = () => memory.getMemory(BRICK, dm.playerIdFor(SARA))!;
        expect(known().relationship).toMatchObject({ totalConversations: 0, totalMessages: 0 });
        await say('it arrived');
        expect(known().relationship.totalConversations).toBe(1);
    });

    it('adds nothing to a conversation that could not be read from Orbit, so a save never replaces it', async () => {
        const memory = new ConversationMemory();
        Object.assign(memory, { loadMemories: vi.fn(async () => Promise.reject(new Error('Orbit unreachable'))) });
        const { dm, lines } = service(memory);
        Object.assign(dm, { loadedBots: new Set() });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await dm.keepPosted(BRICK, sara, REMINDER, Date.now(), '$reminder');
        expect(lines()).toEqual([]);
        warn.mockRestore();
    });

    it('is saved with the conversation, so it is still there after a restart', async () => {
        vi.useFakeTimers();
        const persistent = new PersistentMemory({ debounceInterval: 10 });
        const saveMemory = vi.fn(async () => undefined);
        Object.assign(persistent.getMemoryStorage(), { saveMemory, loadMemories: async () => [] });
        const { dm } = service(persistent);
        await dm.keepPosted(BRICK, sara, REMINDER, Date.now(), '$reminder');
        await vi.advanceTimersByTimeAsync(20);
        expect(saveMemory).toHaveBeenCalledWith(
            BRICK,
            expect.objectContaining({ userUuid: sara.uuid, conversationHistory: [expect.objectContaining({ message: REMINDER, sender: 'bot' })] }),
            'periodic',
            // Whether no Forget of the person came while it was on its way
            expect.any(Function),
            // And what to do if Orbit refuses it
            expect.any(Function)
        );
        vi.useRealTimers();
    });

    it('is kept once when the same message is offered again after a restart', async () => {
        vi.useFakeTimers();
        const saved: any[] = [];
        const process = () => {
            const persistent = new PersistentMemory({ debounceInterval: 10 });
            Object.assign(persistent.getMemoryStorage(), {
                saveMemory: async (_botId: string, memory: unknown) => void saved.push(structuredClone(memory)),
                loadMemories: async () => saved.slice(-1),
            });
            const running = service(persistent);
            Object.assign(running.dm, { loadedBots: new Set() });
            return running;
        };
        // The same transaction id gives the same Matrix event, before and after
        const report = async (dm: DmReplyService) => {
            await chat(dm).bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'computer-report:7');
            await vi.advanceTimersByTimeAsync(20);
        };
        await report(process().dm);
        expect(saved.at(-1).conversationHistory).toHaveLength(1);

        const restarted = process();
        await report(restarted.dm);
        expect(restarted.lines()).toEqual([`bot: ${REMINDER}`]);
        vi.useRealTimers();
    });
});

describe('keeping what a Brick posted', () => {
    it('does not put back what was forgotten while the post waited behind a reply', async () => {
        vi.useFakeTimers();
        const persistent = new PersistentMemory({ debounceInterval: 10 });
        Object.assign(persistent.getMemoryStorage(), { saveMemory: async () => true, loadMemories: async () => [] });
        const { dm, say, lines, stopAnswering, carryOn } = service(persistent);
        await say('hello');
        stopAnswering();
        const reply = say('and another thing');
        const kept = dm.keepPosted(BRICK, sara, REMINDER, Date.now(), '$reminder');
        persistent.forget(BRICK, { everyone: false, userUuids: [sara.uuid] });
        carryOn();
        await reply;
        expect(await kept).toBe(true);
        expect(lines()).not.toContain(`bot: ${REMINDER}`);
        vi.useRealTimers();
    });

    it('does not put back what was forgotten while the post was being sent', async () => {
        const persistent = new PersistentMemory({ debounceInterval: 10 });
        Object.assign(persistent.getMemoryStorage(), { saveMemory: async () => true, loadMemories: async () => [] });
        const { dm, lines } = service(persistent);
        const posted = await dm.forgetMark(BRICK);
        persistent.forget(BRICK, { everyone: false, userUuids: [sara.uuid] });
        await dm.keepPosted(BRICK, sara, REMINDER, Date.now(), '$reminder', posted);
        expect(lines()).toEqual([]);
    });

    /** A Brick whose memories were not read yet, posting; `read` is what the first read of them does. */
    function unread(read: (persistent: PersistentMemory) => Promise<unknown[]>) {
        const persistent = new PersistentMemory({ debounceInterval: 10 });
        const loadMemories = vi.fn(() => read(persistent));
        Object.assign(persistent.getMemoryStorage(), { saveMemory: async () => true, loadMemories });
        const running = service(persistent);
        Object.assign(running.dm, { loadedBots: new Set() });
        const talk = chat(running.dm);
        talk.deps.forgetMark = (botId: string) => running.dm.forgetMark(botId);
        return { ...running, ...talk, persistent, loadMemories };
    }
    const forgetSara = (memory: PersistentMemory) => memory.forget(BRICK, { everyone: false, userUuids: [sara.uuid] });

    it('keeps a post of a Brick whose first read takes in a Forget from before it', async () => {
        const { bridge, client, deps, lines } = unread(async (memory) => {
            forgetSara(memory);
            return [];
        });
        await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        await deps.keepPosted.mock.results[0].value;
        expect(lines()).toEqual([`bot: ${REMINDER}`]);
    });

    it('does not put back what was forgotten while a post was sent by a Brick whose memories were not read yet', async () => {
        const { bridge, client, deps, lines, persistent } = unread(async () => []);
        client.sendMessage.mockImplementationOnce(async () => {
            forgetSara(persistent);
            return '$posted';
        });
        await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1');
        await deps.keepPosted.mock.results[0].value;
        expect(lines()).toEqual([]);
    });

    it('sends a post without waiting long for that first read, and does not keep it when the read then names the person', async () => {
        vi.useFakeTimers();
        const { bridge, client, deps, lines } = unread(async (memory) => {
            await new Promise((resolve) => setTimeout(resolve, 20_000));
            forgetSara(memory);
            return [];
        });
        const spoke = bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1');
        await vi.advanceTimersByTimeAsync(6_000);
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(await spoke).toMatchObject({ ok: true });
        await vi.advanceTimersByTimeAsync(60_000);
        await deps.keepPosted.mock.results[0].value;
        expect(lines()).toEqual([]);
        vi.useRealTimers();
    });

    it('keeps an already delivered post after a temporary read failure, without sending it again', async () => {
        vi.useFakeTimers();
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const { bridge, client, deps, loadMemories, lines, persistent } = unread(async () => []);
            const save = vi.spyOn(persistent.getMemoryStorage(), 'saveMemory');
            // Before the send and on its first attempt to add the line, Orbit is unavailable.
            loadMemories.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
            expect(await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1')).toEqual({ ok: true, eventId: '$posted-1' });
            expect(await deps.keepPosted.mock.results[0].value).toBe(false);
            expect(lines()).toEqual([]);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(lines()).toEqual([`bot: ${REMINDER}`]);
            expect(save).toHaveBeenCalledWith(BRICK, expect.objectContaining({ userUuid: sara.uuid }), 'periodic', expect.any(Function), expect.any(Function));
            expect(deps.keepPosted.mock.calls[1]).toEqual(deps.keepPosted.mock.calls[0]);
            expect(deps.keepPosted).toHaveBeenCalledTimes(2);
            expect(client.sendMessage).toHaveBeenCalledTimes(1);
        } finally {
            warning.mockRestore();
            vi.useRealTimers();
        }
    });

    it('retries only the memory write after a rejection and honours Forget during the wait', async () => {
        vi.useFakeTimers();
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const { bridge, client, deps, lines, persistent } = unread(async () => []);
            deps.keepPosted.mockRejectedValueOnce(new Error('offline'));
            await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'brick-run:run-1');
            await vi.advanceTimersByTimeAsync(0);
            forgetSara(persistent);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(deps.keepPosted).toHaveBeenCalledTimes(2);
            expect(lines()).toEqual([]);
            expect(client.sendMessage).toHaveBeenCalledTimes(1);
        } finally {
            warning.mockRestore();
            vi.useRealTimers();
        }
    });

    it('offers a post again when it could not be kept the first time', async () => {
        const { dm } = service();
        const { bridge, deps } = chat(dm);
        deps.keepPosted.mockImplementationOnce(async () => false);
        await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'computer-report:7');
        await new Promise((resolve) => setImmediate(resolve));
        deps.keepPosted.mockImplementationOnce(async () => false);
        await (bridge as any).keepPost(BRICK, SARA, { uuid: sara.uuid, isGuest: false }, '$posted-1', REMINDER, Date.now());
        expect(deps.keepPosted).toHaveBeenCalledTimes(2);
    });

    it('does not keep the words of a second try whose message cannot be read', async () => {
        const { dm } = service();
        const { bridge, client, deps } = chat(dm);
        client.getEvent.mockResolvedValue(null as never);
        await bridge.speakInDirectChat(BRICK, SARA, REMINDER, 'computer-report:7', { again: true });
        expect(deps.keepPosted).not.toHaveBeenCalled();
    });
});

