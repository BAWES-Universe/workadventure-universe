/**
 * Who is beside a caller (game #2004): most callers are seen by no bot, so their own game says it over the call's space,
 * and a spoken yes needs a tap only while someone may be there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateSpaceEvent, ServerToClientMessage, SpaceUser } from '@workadventure/messages';
import { BotClient } from '../client/BotClient';
import { BotManager } from '../server/BotManager';
import { sayingCallReplies } from '../server/CallReplies';
import type { DmPerson } from '../server/DmReplyService';
import { callSpaceName } from '../../libs/shared-utils/src/Space/callSpaceName';

const SPACE = callSpaceName({ botId: 'b1', callerUuid: 'uuid-1', callId: 'c1' });
const BOT = 'call_bot';
const CALLER = SpaceUser.fromPartial({ spaceUserId: 'room_7', uuid: 'uuid-1', name: 'Sam' });
const person: DmPerson = { matrixUserId: '@sam:example.test', uuid: 'uuid-1', name: 'Sam', isGuest: false };

/** A bot's connection to one call, as after it took it: in the space, with its caller listed there. */
function callClient(callOnly = true) {
    const client = new BotClient({
        botId: 'b1',
        name: 'Nora',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 0, y: 0 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
        callOnly,
    });
    const internals = client as unknown as {
        spaces: Map<string, string>;
        callerIds: Map<string, string>;
        handleMessage(data: Uint8Array): Promise<void>;
        handleSubMessage(message: unknown): Promise<void>;
        emitLeaveSpace(spaceName: string): Promise<void>;
    };
    internals.spaces.set(SPACE, BOT);
    internals.callerIds.set(SPACE, CALLER.spaceUserId);
    return { client, internals };
}

type Said = { alone: boolean; sender?: SpaceUser; receiver?: string; space?: string };

/** The event as the pusher delivers it to the bot: encoded, so the protocol carries it too. */
const delivered = ({ alone, sender = CALLER, receiver = BOT, space = SPACE }: Said) => ({
    message: {
        $case: 'privateEvent' as const,
        privateEvent: {
            spaceName: space,
            receiverUserId: receiver,
            sender,
            spaceEvent: PrivateSpaceEvent.fromPartial({ event: { $case: 'callerBeside', callerBeside: { alone } } }),
        },
    },
});

const receive = (t: ReturnType<typeof callClient>, ...said: Said[]) =>
    t.internals.handleMessage(
        ServerToClientMessage.encode(ServerToClientMessage.fromPartial({ message: { $case: 'batchMessage', batchMessage: { event: '', payload: said.map(delivered) } } })).finish()
    );

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.useRealTimers());

describe("what a caller's game says about who is beside them", () => {
    it('is unknown until it says something, then is what it last said', async () => {
        const t = callClient();
        expect(t.client.callerBeside(SPACE)).toBeUndefined();
        await receive(t, { alone: true });
        expect(t.client.callerBeside(SPACE)).toBe(false);
        await receive(t, { alone: false });
        expect(t.client.callerBeside(SPACE)).toBe(true);
    });

    it('is taken only from the person the call is for, to this bot, in its own call', async () => {
        const otherSpace = callSpaceName({ botId: 'b2', callerUuid: 'uuid-1', callId: 'c1' });
        const refused: Said[] = [
            { alone: true, sender: SpaceUser.fromPartial({ spaceUserId: 'room_8', uuid: 'uuid-2' }) },
            { alone: true, sender: SpaceUser.fromPartial({ spaceUserId: 'room_7', uuid: 'uuid-1', tags: ['bot'] }) },
            { alone: true, receiver: 'room_9' },
            { alone: true, space: otherSpace },
        ];
        for (const said of refused) {
            const t = callClient();
            t.internals.spaces.set(otherSpace, BOT);
            t.internals.callerIds.set(otherSpace, CALLER.spaceUserId);
            await receive(t, said);
            expect(t.client.callerBeside(said.space ?? SPACE)).toBeUndefined();
        }
        const walking = callClient(false);
        await receive(walking, { alone: true });
        expect(walking.client.callerBeside(SPACE)).toBeUndefined();
    });

    it('still counts someone who stepped away after the words being judged began', async () => {
        vi.useFakeTimers();
        const t = callClient();
        vi.setSystemTime(1000);
        await receive(t, { alone: true });
        // Never anyone there: the first word of being alone is no one leaving
        expect(t.client.callerBeside(SPACE, 500)).toBe(false);
        vi.setSystemTime(2000);
        await receive(t, { alone: false });
        vi.setSystemTime(3000);
        await receive(t, { alone: true });
        expect(t.client.callerBeside(SPACE, 2500)).toBe(true);
        expect(t.client.callerBeside(SPACE, 3500)).toBe(false);
        expect(t.client.callerBeside(SPACE)).toBe(false);
        // Saying it again moves nothing
        vi.setSystemTime(4000);
        await receive(t, { alone: true });
        expect(t.client.callerBeside(SPACE, 3500)).toBe(false);
    });

    it('keeps the order it arrived in, behind a message that is still being handled', async () => {
        const t = callClient();
        const handle = t.internals.handleSubMessage.bind(t.internals);
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        let first = true;
        t.internals.handleSubMessage = async (message) => {
            if (first) {
                first = false;
                await held;
            }
            return handle(message);
        };
        const older = receive(t, { alone: true }, { alone: true });
        await receive(t, { alone: false });
        release();
        await older;
        expect(t.client.callerBeside(SPACE)).toBe(true);
    });

    it('does not outlive the call, nor the connection the caller said it on', async () => {
        const t = callClient();
        await receive(t, { alone: true });
        t.internals.callerIds.set(SPACE, 'room_12');
        expect(t.client.callerBeside(SPACE)).toBeUndefined();

        const ended = callClient();
        await receive(ended, { alone: true });
        ended.internals.emitLeaveSpace = async () => undefined;
        await ended.client.endCall(SPACE);
        ended.internals.callerIds.set(SPACE, CALLER.spaceUserId);
        expect(ended.client.callerBeside(SPACE)).toBeUndefined();
    });
});

describe('whether a caller is in company', () => {
    const manager = (seen?: { inCompany?: boolean; alone?: boolean }) => {
        const bots = Object.create(BotManager.prototype) as BotManager;
        const client = { seesInCompany: () => seen?.inCompany === true, seesAlone: () => seen?.alone === true };
        Object.assign(bots, { bots: new Map(seen ? [['b9', { client }]] : []) });
        return bots;
    };
    const call = (beside: boolean | undefined) => ({ client: { callerBeside: () => beside } as unknown as BotClient, spaceName: SPACE });

    it.each([
        ['their game says nobody is, and no bot sees them', undefined, false, false],
        ['their game says someone is, and no bot sees them', undefined, true, true],
        ['their game says someone is, though a bot sees them alone', { alone: true }, true, true],
        ['their game says nobody is, but a bot sees them with others', { inCompany: true }, false, true],
        ['their game said nothing, and no bot sees them', undefined, undefined, true],
        ['their game said nothing, and a bot sees them alone', { alone: true }, undefined, false],
    ])('%s', (_name, seen, beside, company) => {
        expect(manager(seen).callerInCompany('uuid-1', call(beside))).toBe(company);
    });

    async function spokenYes(t: ReturnType<typeof callClient>, startedAt: number) {
        const client = t.client;
        vi.spyOn(client, 'heardInCall').mockReturnValue(true);
        vi.spyOn(client, 'spokenStartInCall').mockReturnValue(startedAt);
        vi.spyOn(client, 'startCallReply').mockReturnValue(undefined);
        const bots = manager();
        Object.assign(bots, { calls: new Map([['key', { client, spaceName: SPACE, account: 'uuid-1', botId: 'b1' }]]), callOf: () => ({ client, spaceName: SPACE }) });
        const asks = { spokenAnswer: vi.fn().mockResolvedValue('yes'), spokenQuestion: vi.fn(), questionHeard: vi.fn() };
        await sayingCallReplies(bots, vi.fn(), undefined, asks as never)('b1', person, 'yes', [], { spoken: { turnId: 't1', words: 'yes' }, roomId: '!a' });
        return asks.spokenAnswer.mock.calls[0][4] as { company?: boolean };
    }

    it('lets the spoken yes of an unseen caller through once their game says they are alone, and not before', async () => {
        const t = callClient();
        expect((await spokenYes(t, Date.now())).company).toBe(true);
        await receive(t, { alone: true });
        expect((await spokenYes(t, Date.now())).company).toBeUndefined();
    });

    it('judges the yes by when it was said: someone there then still counts', async () => {
        const t = callClient();
        const startedAt = Date.now() - 1;
        await receive(t, { alone: false });
        await receive(t, { alone: true });
        expect((await spokenYes(t, startedAt)).company).toBe(true);
        // Said after they had gone
        expect((await spokenYes(t, Date.now() + 1)).company).toBeUndefined();
    });
});
