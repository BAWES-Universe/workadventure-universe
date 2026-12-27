/**
 * A bot's call-only connection (game #2004): no room, no body on the map. It is ready as soon as its socket opens, its
 * voice starts then, and it hangs up when the caller leaves the call's space. Nothing in a call is greeted in writing,
 * and what the person says is not asked of Orbit's chat rule again (the call was allowed when it started).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callSpaceName } from '../../libs/shared-utils/src/Space/callSpaceName';

const { sockets, FakeSocket } = vi.hoisted(() => {
    const sockets: unknown[] = [];
    class FakeSocket {
        static OPEN = 1;
        readyState = 1;
        binaryType = '';
        private handlers = new Map<string, (...args: unknown[]) => void>();
        constructor(
            readonly url: string,
            readonly protocols: string[]
        ) {
            sockets.push(this);
        }
        on(event: string, handler: (...args: unknown[]) => void): this {
            this.handlers.set(event, handler);
            return this;
        }
        emit(event: string, ...args: unknown[]): void {
            this.handlers.get(event)?.(...args);
        }
        send = vi.fn();
        close = vi.fn();
        pong = vi.fn();
    }
    return { sockets, FakeSocket };
});
vi.mock('ws', () => ({ default: FakeSocket, WebSocket: FakeSocket }));

import { BotClient } from '../client/BotClient';
import { adminApiService } from '../server/AdminApiService';

const SPACE = callSpaceName({ botId: 'b1', callerUuid: 'uuid-1', callId: 'c1' });

function bot(callOnly: boolean) {
    const client = new BotClient({
        botId: 'b1',
        name: 'Nora',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
        callOnly,
    });
    const internals = client as unknown as {
        joined: boolean;
        startVoice: () => void;
        handleSubMessage(m: unknown): Promise<void>;
        mayChat(space: string, sender: number, message: object): Promise<boolean>;
        emitJoinSpace: (...args: unknown[]) => Promise<string>;
        emitAddSpaceFilter: (...args: unknown[]) => void;
        sendSpaceUserUpdate: (...args: unknown[]) => void;
        spaces: Map<string, string>;
        spaceUserIdOf(spaceName: string, playerId: number): string | undefined;
    };
    return { client, internals };
}

beforeEach(() => {
    sockets.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('BotClient call-only connection', () => {
    it('asks for a call-only connection, and is ready with its voice once the socket opens', async () => {
        const { client, internals } = bot(true);
        const startVoice = vi.fn();
        internals.startVoice = startVoice;
        const connecting = client.connect();
        (sockets[0] as InstanceType<typeof FakeSocket>).emit('open');
        await connecting;
        expect(new URL((sockets[0] as InstanceType<typeof FakeSocket>).url).searchParams.get('callOnly')).toBe('true');
        expect(internals.joined).toBe(true);
        expect(startVoice).toHaveBeenCalledTimes(1);
    });

    it('an ordinary bot does not ask for it and waits for the room to confirm the join', async () => {
        const { client, internals } = bot(false);
        const startVoice = vi.fn();
        internals.startVoice = startVoice;
        const connecting = client.connect();
        (sockets[0] as InstanceType<typeof FakeSocket>).emit('open');
        await connecting;
        expect(new URL((sockets[0] as InstanceType<typeof FakeSocket>).url).searchParams.has('callOnly')).toBe(false);
        expect(internals.joined).toBe(false);
        expect(startVoice).not.toHaveBeenCalled();
    });

    it('is not greeted in writing in a call, and a call is not asked about again as chat', async () => {
        const { client, internals } = bot(true);
        const gate = { check: vi.fn().mockResolvedValue({ allowed: false, kind: 'refused', code: 'not_allowed', line: 'No' }) };
        client.setAccessGate(gate as never);
        client.setBehavior({ setBot: vi.fn(), getConfiguredFacing: vi.fn() } as never);
        expect(await client.mayGreet(SPACE, 7)).toBe(false);
        expect(await internals.mayChat(SPACE, 7, {})).toBe(true);
        expect(gate.check).not.toHaveBeenCalled();
    });

    it('admits only a call the game makes for this bot, and only its caller', async () => {
        const { client, internals } = bot(true);
        client.setBehavior({ setBot: vi.fn(), getConfiguredFacing: vi.fn(), onSpaceUserJoined: vi.fn() } as never);
        // A name that only starts like a call's, or one made for another bot, is no call of this bot's
        expect(await internals.mayChat('call__zz', 7, {})).toBe(false);
        expect(await internals.mayChat(`${SPACE}_extra`, 7, {})).toBe(false);
        expect(await internals.mayChat(callSpaceName({ botId: 'another-bot', callerUuid: 'uuid-1', callId: 'c1' }), 7, {})).toBe(false);
        expect(await internals.mayChat(SPACE, 7, {})).toBe(true);
        // Once the caller is in the space, a line from any other member of it is not theirs
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_7' } } });
        const mayChat = internals.mayChat as unknown as (space: string, sender: number, message: object, spaceUserId?: string) => Promise<boolean>;
        expect(await mayChat.call(client, SPACE, 7, {}, 'room_7')).toBe(true);
        expect(await mayChat.call(client, SPACE, 8, {}, 'room_8')).toBe(false);
        // And a bot takes no call that is not its own
        internals.emitJoinSpace = vi.fn().mockResolvedValue('call_abc');
        expect(await client.acceptCall('call__zz')).toBe(false);
        expect(await client.acceptCall(callSpaceName({ botId: 'another-bot', callerUuid: 'uuid-1', callId: 'c1' }))).toBe(false);
        expect(internals.emitJoinSpace).not.toHaveBeenCalled();
    });

    it('takes a call by joining its space with nothing to show', async () => {
        const { client, internals } = bot(true);
        const onSpaceJoined = vi.fn();
        client.setBehavior({ setBot: vi.fn(), onSpaceJoined, getConfiguredFacing: vi.fn() } as never);
        internals.emitJoinSpace = vi.fn().mockResolvedValue('call_abc');
        internals.emitAddSpaceFilter = vi.fn();
        const update = vi.fn();
        internals.sendSpaceUserUpdate = update;
        expect(await client.acceptCall(SPACE)).toBe(true);
        expect(internals.spaces.get(SPACE)).toBe('call_abc');
        expect(update).toHaveBeenCalledWith(SPACE, { cameraState: false, microphoneState: false, screenSharingState: false });
        expect(onSpaceJoined).toHaveBeenCalledWith(SPACE);
    });

    it('takes no call that is not one, and an ordinary bot takes none at all', async () => {
        const { client, internals } = bot(true);
        internals.emitJoinSpace = vi.fn().mockResolvedValue('x');
        expect(await client.acceptCall('some-bubble')).toBe(false);
        expect(await bot(false).client.acceptCall(SPACE)).toBe(false);
        expect(internals.emitJoinSpace).not.toHaveBeenCalled();
    });

    it('hangs up when the caller leaves the space, and not when something else does', async () => {
        const { client, internals } = bot(true);
        client.setBehavior({ setBot: vi.fn(), onSpaceUserLeft: vi.fn(), getConfiguredFacing: vi.fn() } as never);
        internals.spaces.set(SPACE, 'call_abc');
        const over = vi.fn();
        client.onCallOver = over;
        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: SPACE, spaceUserId: 'call_abc' } });
        expect(over).not.toHaveBeenCalled();
        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: 'a-bubble', spaceUserId: 'room_7' } });
        expect(over).not.toHaveBeenCalled();
        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: SPACE, spaceUserId: 'room_7' } });
        expect(over).toHaveBeenCalledWith(SPACE);
    });

    it('tells when the caller is in the call space: they came in, or were there before the bot', async () => {
        const { client, internals } = bot(true);
        client.setBehavior({ setBot: vi.fn(), onSpaceUserJoined: vi.fn(), getConfiguredFacing: vi.fn() } as never);
        const joined = vi.fn();
        client.onCallJoined = joined;
        await internals.handleSubMessage({ $case: 'initSpaceUsersMessage', initSpaceUsersMessage: { spaceName: SPACE, users: [] } });
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: 'a-bubble', user: { spaceUserId: 'room_7' } } });
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'call_abc' } } });
        expect(joined).not.toHaveBeenCalled();
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_7' } } });
        expect(joined).toHaveBeenCalledWith(SPACE);
        joined.mockClear();
        await internals.handleSubMessage({ $case: 'initSpaceUsersMessage', initSpaceUsersMessage: { spaceName: SPACE, users: [{ spaceUserId: 'room_7' }] } });
        expect(joined).toHaveBeenCalledWith(SPACE);
    });

    it('never reads a call-only id as a player number when people are listed or join', async () => {
        const { client, internals } = bot(true);
        const onSpaceUserJoined = vi.fn();
        client.setBehavior({ setBot: vi.fn(), onSpaceUserJoined, getConfiguredFacing: vi.fn() } as never);
        await internals.handleSubMessage({
            $case: 'initSpaceUsersMessage',
            initSpaceUsersMessage: { spaceName: SPACE, users: [{ spaceUserId: 'call_12345678-aaaa', name: 'x' }] },
        });
        await internals.handleSubMessage({
            $case: 'addSpaceUserMessage',
            addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'call_87654321-bbbb', name: 'y' } },
        });
        for (const [, id] of onSpaceUserJoined.mock.calls) expect(id).not.toBe(12345678);
        for (const [, id] of onSpaceUserJoined.mock.calls) expect(id).not.toBe(87654321);
    });

    it("addresses a reply meant for the caller alone to the caller's own id, not to one built from the bot's", async () => {
        const { client, internals } = bot(true);
        client.setBehavior({ setBot: vi.fn(), onSpaceUserJoined: vi.fn(), getConfiguredFacing: vi.fn() } as never);
        internals.spaces.set(SPACE, 'call_abc');
        expect(internals.spaceUserIdOf(SPACE, 7)).toBeUndefined();
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_7' } } });
        expect(internals.spaceUserIdOf(SPACE, 7)).toBe('room_7');
    });

    it("sends a limit card and an ask to the caller's own id in a call, and to none before the caller is there", async () => {
        const { client, internals } = bot(true);
        client.setBehavior({ setBot: vi.fn(), onSpaceUserJoined: vi.fn(), getConfiguredFacing: vi.fn() } as never);
        internals.spaces.set(SPACE, 'call_abc');
        const sent = vi.spyOn(client as unknown as { send(m: unknown): boolean }, 'send').mockImplementation(() => true);
        const receivers = () =>
            sent.mock.calls.map(([m]) => (m as { message: { privateEvent: { receiverUserId: string } } }).message.privateEvent.receiverUserId);
        const card = { limit: 'l', resetsAt: 'r', who: 'w' };
        const ask = { kind: 'reply' as const, id: 'a', revision: 1, body: 'b' };
        client.sendReplyLimitCard(SPACE, 7, card);
        expect(client.sendAskEvent(SPACE, 7, ask)).toBe(false);
        expect(sent).not.toHaveBeenCalled();
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_7' } } });
        client.sendReplyLimitCard(SPACE, 7, card);
        expect(client.sendAskEvent(SPACE, 7, ask)).toBe(true);
        expect(receivers()).toEqual(['room_7', 'room_7']);
    });

    it('never takes the random id of a call-only connection for a player number', async () => {
        const { client, internals } = bot(true);
        const onSpaceUserLeft = vi.fn();
        client.setBehavior({ setBot: vi.fn(), onSpaceUserLeft, getConfiguredFacing: vi.fn() } as never);
        // A uuid starting with digits would parse as a number if the prefix were not recognised
        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: SPACE, spaceUserId: 'call_12345678-aaaa' } });
        expect(onSpaceUserLeft).toHaveBeenCalledWith(SPACE, 0);
    });

    it('knows who the caller is for the books, though the bot\u2019s own id in a call is a random one with no room in it', async () => {
        vi.spyOn(adminApiService, 'isConfigured').mockReturnValue(true);
        vi.stubEnv('BOT_SERVICE_TOKEN', 'token');
        try {
            const { client, internals } = bot(true);
            client.setFullConfig({ botId: 'b1', voiceEnabled: true } as never);
            client.setBehavior({ setBot: vi.fn(), onSpaceUserJoined: vi.fn(), getConfiguredFacing: vi.fn() } as never);
            internals.spaces.set(SPACE, 'call_abc');
            internals.startVoice();
            const talkerOf = (client as unknown as { voice: { talkerOf: (id: number) => { userId: string; isGuest: boolean } | null } }).voice.talkerOf;
            expect(talkerOf(7)).toBeNull();
            await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_7', uuid: 'uuid-caller', isLogged: true, tags: [] } } });
            expect(talkerOf(7)).toEqual({ userId: 'uuid-caller', isGuest: false });
        } finally {
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
        }
    });
});
