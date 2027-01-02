/**
 * Starting and ending a call with a bot (game #2004): the call's client is its own, never one of the bots standing in
 * a room; there is one live call per person and bot; and the bot hangs up when the caller does.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotManager, CALL_JOIN_DEADLINE_MS, CALL_QUIET_GRACE_MS, CALL_RECHECK_MS, CALL_WATCH_MS } from '../server/BotManager';
import { PersistentMemory } from '../memory/PersistentMemory';
import { BotCannotCallError, BotUnavailableError } from '../utils/summonErrors';
import { CALL_QUIET_MS, isCallSpaceName, parseCallSpaceName } from '../../libs/shared-utils/src/Space/callSpaceName';

function fakeClient(options: { accept?: boolean } = {}) {
    return {
        onDisconnect: undefined as (() => void) | undefined,
        onCallOver: undefined as ((space: string) => void) | undefined,
        onCallJoined: undefined as ((space: string) => void) | undefined,
        connect: vi.fn().mockResolvedValue(undefined),
        acceptCall: vi.fn().mockResolvedValue(options.accept ?? true),
        endCall: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn(),
        callQuietFor: vi.fn().mockReturnValue(0),
        heardInCall: vi.fn().mockReturnValue(false),
        callStillAllowed: undefined as (() => Promise<boolean>) | undefined,
    };
}

function setup(config: Record<string, unknown> | null = { botId: 'b1', name: 'Nora', voiceEnabled: true }) {
    const admin = { isConfigured: () => false, getBotConfiguration: vi.fn().mockResolvedValue(config) };
    const manager = new BotManager(admin as never, {} as never);
    const clients: ReturnType<typeof fakeClient>[] = [];
    const build = vi.spyOn(manager as never as { buildClient: () => unknown }, 'buildClient').mockImplementation((async () => {
        const client = fakeClient();
        clients.push(client);
        return client;
    }) as never);
    return { manager, admin, build, clients };
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('BotManager calls', () => {
    it('finds the live call of an account with a bot, for their direct messages with it', async () => {
        const { manager } = setup();
        const { spaceName } = await manager.startCall('b1', 'uuid-1', undefined, 'account-1');
        expect(manager.callOf('b1', 'account-1')?.spaceName).toBe(spaceName);
        expect(manager.callOf('b1', 'account-2')).toBeUndefined();
        expect(manager.callOf('b2', 'account-1')).toBeUndefined();
        await manager.endCall('b1', 'uuid-1');
        expect(manager.callOf('b1', 'account-1')).toBeUndefined();
    });

    it('hands words heard only in part to the direct chat the call belongs to, once that chat is known', async () => {
        const { manager, clients } = setup();
        const halfHeard = vi.fn();
        Object.assign(manager as never, { aiService: { halfHeard } });
        await manager.startCall('b1', 'uuid-1', undefined, 'account-1');
        const client = clients[0] as ReturnType<typeof fakeClient> & { onCallHalfHeard?: (words: string) => void };
        client.onCallHalfHeard?.('no');
        expect(halfHeard).not.toHaveBeenCalled();
        manager.noteCallRoom('b1', 'account-1', '!dm:x');
        client.onCallHalfHeard?.('no');
        expect(halfHeard.mock.calls).toEqual([['b1', '!dm:x', 'account-1', 'no']]);
    });

    it('opens a call-only connection and joins a private space made for this caller and bot', async () => {
        const { manager, build, clients } = setup();
        const { spaceName } = await manager.startCall('b1', 'uuid-1');
        expect(build).toHaveBeenCalledWith('b1', expect.objectContaining({ voiceEnabled: true }), { callOnly: true });
        expect(isCallSpaceName(spaceName)).toBe(true);
        expect(parseCallSpaceName(spaceName)).toMatchObject({ botId: 'b1', callerUuid: 'uuid-1' });
        expect(clients[0].acceptCall).toHaveBeenCalledWith(spaceName);
        expect(manager.liveCalls()).toBe(1);
    });

    it('is not one of the bots standing in a room', async () => {
        const { manager } = setup();
        await manager.startCall('b1', 'uuid-1');
        expect(manager.getBot('b1')).toBeNull();
        expect(manager.getAllBots()).toEqual([]);
    });

    it('says a bot can take a call only when it is there and has a voice', async () => {
        expect(await setup().manager.canTakeCall('b1')).toBe(true);
        expect(await setup({ botId: 'b1', name: 'Nora', voiceEnabled: false }).manager.canTakeCall('b1')).toBe(false);
        expect(await setup({ botId: 'b1', name: 'Nora', voiceEnabled: true, enabled: false }).manager.canTakeCall('b1')).toBe(false);
        expect(await setup(null).manager.canTakeCall('b1')).toBe(false);
        const broken = setup();
        broken.admin.getBotConfiguration.mockRejectedValue(new Error('down'));
        expect(await broken.manager.canTakeCall('b1')).toBe(false);
    });

    it('keeps one live call per person and bot: a new one replaces the old', async () => {
        const { manager, clients } = setup();
        const first = await manager.startCall('b1', 'uuid-1');
        const second = await manager.startCall('b1', 'uuid-1');
        expect(second.spaceName).not.toBe(first.spaceName);
        expect(clients[0].endCall).toHaveBeenCalledWith(first.spaceName);
        expect(manager.liveCalls()).toBe(1);
        await manager.startCall('b1', 'uuid-2');
        expect(manager.liveCalls()).toBe(2);
    });

    it('refuses a bot that is not there, and a bot with no voice', async () => {
        await expect(setup(null).manager.startCall('b1', 'uuid-1')).rejects.toBeInstanceOf(BotUnavailableError);
        await expect(setup({ botId: 'b1', name: 'Nora', enabled: false }).manager.startCall('b1', 'uuid-1')).rejects.toBeInstanceOf(BotUnavailableError);
        const quiet = setup({ botId: 'b1', name: 'Nora', voiceEnabled: false });
        await expect(quiet.manager.startCall('b1', 'uuid-1')).rejects.toBeInstanceOf(BotCannotCallError);
        expect(quiet.build).not.toHaveBeenCalled();
    });

    it('hangs up and forgets the call when the bot cannot take it', async () => {
        const { manager, build, clients } = setup();
        build.mockImplementationOnce((async () => {
            const client = fakeClient({ accept: false });
            clients.push(client);
            return client;
        }) as never);
        await expect(manager.startCall('b1', 'uuid-1')).rejects.toBeInstanceOf(BotUnavailableError);
        expect(clients[0].disconnect).toHaveBeenCalled();
        expect(manager.liveCalls()).toBe(0);
    });

    it('hangs up when the caller leaves the space, and forgets the call when the connection is lost', async () => {
        const { manager, clients } = setup();
        const { spaceName } = await manager.startCall('b1', 'uuid-1');
        clients[0].onCallOver?.(spaceName);
        expect(clients[0].disconnect).toHaveBeenCalled();
        expect(manager.liveCalls()).toBe(0);

        await manager.startCall('b1', 'uuid-2');
        clients[1].onDisconnect?.();
        expect(manager.liveCalls()).toBe(0);
    });

    it('ends a call on request, once, and only for that person', async () => {
        const { manager, clients } = setup();
        const { spaceName } = await manager.startCall('b1', 'uuid-1');
        expect(await manager.endCall('b1', 'uuid-2')).toBe(false);
        expect(await manager.endCall('b1', 'uuid-1')).toBe(true);
        expect(clients[0].endCall).toHaveBeenCalledWith(spaceName);
        expect(await manager.endCall('b1', 'uuid-1')).toBe(false);
        expect(manager.liveCalls()).toBe(0);
    });

    it('names the call by the id its caller gave, and ends only that call, so a late hang-up for an earlier call leaves the newer one', async () => {
        const { manager, clients } = setup();
        const first = await manager.startCall('b1', 'uuid-1', 'call-aaaa1111');
        expect(parseCallSpaceName(first.spaceName)?.callId).toBe('call-aaaa1111');
        const second = await manager.startCall('b1', 'uuid-1', 'call-bbbb2222');
        expect(parseCallSpaceName(second.spaceName)?.callId).toBe('call-bbbb2222');
        // The first call's hang-up reaches the server after the second call started: it is the second that stays
        expect(await manager.endCall('b1', 'uuid-1', 'call-aaaa1111')).toBe(false);
        expect(manager.liveCalls()).toBe(1);
        expect(clients[1].endCall).not.toHaveBeenCalled();
        expect(await manager.endCall('b1', 'uuid-1', 'call-bbbb2222')).toBe(true);
        expect(clients[1].endCall).toHaveBeenCalledWith(second.spaceName);
        expect(manager.liveCalls()).toBe(0);
    });

    it('cancels a start still being set up only when the hang-up is for that call', async () => {
        const { manager, admin, clients } = setup();
        let answer!: (value: unknown) => void;
        admin.getBotConfiguration.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const starting = manager.startCall('b1', 'uuid-1', 'call-bbbb2222');
        const rejected = expect(starting).rejects.toBeInstanceOf(BotUnavailableError);
        await vi.waitFor(() => expect(admin.getBotConfiguration).toHaveBeenCalled());
        // A hang-up for an earlier call does not cancel this one
        expect(await manager.endCall('b1', 'uuid-1', 'call-aaaa1111')).toBe(false);
        // This call's own does
        expect(await manager.endCall('b1', 'uuid-1', 'call-bbbb2222')).toBe(true);
        answer({ botId: 'b1', name: 'Nora', voiceEnabled: true });
        await rejected;
        expect(clients).toHaveLength(0);
    });

    it('still ends whatever call the person has when the hang-up names none', async () => {
        const { manager } = setup();
        await manager.startCall('b1', 'uuid-1', 'call-aaaa1111');
        expect(await manager.endCall('b1', 'uuid-1')).toBe(true);
        expect(manager.liveCalls()).toBe(0);
    });

    it('does not keep a call a newer start has replaced while it was still connecting', async () => {
        const { manager, build, clients } = setup();
        let release!: () => void;
        build.mockImplementationOnce((async () => {
            const client = fakeClient();
            client.connect.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
            clients.push(client);
            return client;
        }) as never);
        const slow = manager.startCall('b1', 'uuid-1');
        await vi.waitFor(() => expect(clients).toHaveLength(1));
        const fast = await manager.startCall('b1', 'uuid-1');
        release();
        await expect(slow).rejects.toBeInstanceOf(BotUnavailableError);
        expect(clients[0].acceptCall).not.toHaveBeenCalled();
        expect(manager.liveCalls()).toBe(1);
        expect(isCallSpaceName(fast.spaceName)).toBe(true);
    });

    describe('a call nobody joins', () => {
        beforeEach(() => vi.useFakeTimers());
        afterEach(() => vi.useRealTimers());

        it('is hung up when the caller never comes into the space', async () => {
            const { manager, clients } = setup();
            await manager.startCall('b1', 'uuid-1');
            vi.advanceTimersByTime(CALL_JOIN_DEADLINE_MS - 1);
            expect(clients[0].disconnect).not.toHaveBeenCalled();
            expect(manager.liveCalls()).toBe(1);
            vi.advanceTimersByTime(1);
            expect(clients[0].disconnect).toHaveBeenCalled();
            expect(manager.liveCalls()).toBe(0);
        });

        it('stays when the caller joins before the deadline', async () => {
            const { manager, clients } = setup();
            const { spaceName } = await manager.startCall('b1', 'uuid-1');
            clients[0].onCallJoined?.(spaceName);
            vi.advanceTimersByTime(CALL_JOIN_DEADLINE_MS * 3);
            expect(clients[0].disconnect).not.toHaveBeenCalled();
            expect(manager.liveCalls()).toBe(1);
        });

        it('sets no deadline when the caller was already in the space when the bot came in', async () => {
            const { manager, build, clients } = setup();
            build.mockImplementationOnce((async () => {
                const client = fakeClient();
                client.acceptCall.mockImplementation((space: string) => {
                    client.onCallJoined?.(space);
                    return Promise.resolve(true);
                });
                clients.push(client);
                return client;
            }) as never);
            await manager.startCall('b1', 'uuid-1');
            // Only the look at the live call: no deadline
            expect(vi.getTimerCount()).toBe(1);
            vi.advanceTimersByTime(CALL_JOIN_DEADLINE_MS * 2);
            expect(manager.liveCalls()).toBe(1);
        });

        it('leaves no timer behind when the call ends any way', async () => {
            const { manager, clients } = setup();
            await manager.startCall('b1', 'uuid-1');
            // The join deadline and the look at the live call
            expect(vi.getTimerCount()).toBe(2);
            await manager.endCall('b1', 'uuid-1');
            expect(vi.getTimerCount()).toBe(0);

            const { spaceName } = await manager.startCall('b1', 'uuid-2');
            clients[1].onCallOver?.(spaceName);
            expect(vi.getTimerCount()).toBe(0);

            await manager.startCall('b1', 'uuid-3');
            clients[2].onDisconnect?.();
            expect(vi.getTimerCount()).toBe(0);

            await manager.startCall('b1', 'uuid-4');
            await manager.startCall('b1', 'uuid-4');
            expect(vi.getTimerCount()).toBe(2);
            (manager as never as { botRegistry: unknown }).botRegistry = { disconnect: vi.fn().mockResolvedValue(undefined) };
            await manager.shutdown();
            expect(vi.getTimerCount()).toBe(0);
        });
    });

    it('keeps exactly one live call when two starts for the same person and bot run together', async () => {
        const { manager, clients } = setup();
        const results = await Promise.allSettled([manager.startCall('b1', 'uuid-1'), manager.startCall('b1', 'uuid-1')]);
        expect(manager.liveCalls()).toBe(1);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        // Whatever was built for the start that lost is not left connected
        const kept = clients.filter((c) => c.disconnect.mock.calls.length === 0 && c.endCall.mock.calls.length === 0);
        expect(kept.length).toBeLessThanOrEqual(1);
    });

    it('does not connect a call the caller hung up on while its settings were still being fetched', async () => {
        const { manager, admin, clients } = setup();
        let answer!: (value: unknown) => void;
        admin.getBotConfiguration.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const starting = manager.startCall('b1', 'uuid-1');
        const rejected = expect(starting).rejects.toBeInstanceOf(BotUnavailableError);
        await vi.waitFor(() => expect(admin.getBotConfiguration).toHaveBeenCalled());
        // The hang-up arrives while the settings are still on their way
        expect(await manager.endCall('b1', 'uuid-1')).toBe(true);
        answer({ botId: 'b1', name: 'Nora', voiceEnabled: true });
        await rejected;
        expect(clients).toHaveLength(0);
        expect(manager.liveCalls()).toBe(0);
    });

    it('does not connect a call the caller hung up on while its client was being built', async () => {
        const { manager, build, clients } = setup();
        let built!: () => void;
        build.mockImplementationOnce(
            (() =>
                new Promise((resolve) => {
                    built = () => {
                        const client = fakeClient();
                        clients.push(client);
                        resolve(client);
                    };
                })) as never
        );
        const starting = manager.startCall('b1', 'uuid-1');
        const rejected = expect(starting).rejects.toBeInstanceOf(BotUnavailableError);
        await vi.waitFor(() => expect(build).toHaveBeenCalled());
        await manager.endCall('b1', 'uuid-1');
        built();
        await rejected;
        expect(clients[0].connect).not.toHaveBeenCalled();
        expect(manager.liveCalls()).toBe(0);
    });

    it('cancels a start still being set up when the server shuts down', async () => {
        const { manager, admin } = setup();
        let answer!: (value: unknown) => void;
        admin.getBotConfiguration.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const starting = manager.startCall('b1', 'uuid-1');
        const rejected = expect(starting).rejects.toBeInstanceOf(BotUnavailableError);
        await vi.waitFor(() => expect(admin.getBotConfiguration).toHaveBeenCalled());
        (manager as never as { botRegistry: unknown }).botRegistry = { disconnect: vi.fn().mockResolvedValue(undefined) };
        await manager.shutdown();
        answer({ botId: 'b1', name: 'Nora', voiceEnabled: true });
        await rejected;
        expect(manager.liveCalls()).toBe(0);
    });

    it('does not say a call is on when it was ended while the bot was taking it', async () => {
        const { manager, build, clients } = setup();
        let accepted!: (value: boolean) => void;
        build.mockImplementationOnce((async () => {
            const client = fakeClient();
            client.acceptCall.mockImplementation(
                () =>
                    new Promise<boolean>((resolve) => {
                        accepted = resolve;
                    })
            );
            clients.push(client);
            return client;
        }) as never);
        const starting = manager.startCall('b1', 'uuid-1');
        const rejected = expect(starting).rejects.toBeInstanceOf(BotUnavailableError);
        await vi.waitFor(() => expect(clients[0]?.acceptCall).toHaveBeenCalled());
        await manager.endCall('b1', 'uuid-1');
        accepted(true);
        await rejected;
        expect(manager.liveCalls()).toBe(0);
        expect(clients[0].disconnect).toHaveBeenCalled();
    });
});

describe('the server ends a call itself (#2004)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const QUIET = CALL_QUIET_MS + CALL_QUIET_GRACE_MS;

    async function live(account: string | undefined = 'account-1') {
        const t = setup();
        const check = vi.fn().mockResolvedValue({ allowed: true, kind: 'allowed' });
        Object.assign(t.manager, { accessGate: { check } });
        const { spaceName } = await t.manager.startCall('b1', 'uuid-1', undefined, account);
        t.clients[0].onCallJoined?.(spaceName);
        return { ...t, spaceName, client: t.clients[0], check };
    }

    it('hangs up a call gone quiet, a little after the caller\u2019s own game would', async () => {
        const { manager, client, spaceName } = await live();
        client.callQuietFor.mockReturnValue(QUIET - 1);
        await vi.advanceTimersByTimeAsync(CALL_WATCH_MS);
        expect(manager.liveCalls()).toBe(1);
        client.callQuietFor.mockReturnValue(QUIET);
        await vi.advanceTimersByTimeAsync(CALL_WATCH_MS);
        expect(client.endCall).toHaveBeenCalledWith(spaceName);
        expect(manager.liveCalls()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not call it quiet while a card raised in the call waits', async () => {
        const { manager, client } = await live();
        const waiting = vi.fn().mockReturnValue(true);
        manager.setCallCards(waiting);
        manager.noteCallRoom('b1', 'account-1', '!dm');
        client.callQuietFor.mockReturnValue(QUIET);
        await vi.advanceTimersByTimeAsync(CALL_WATCH_MS);
        expect(manager.liveCalls()).toBe(1);
        expect(waiting).toHaveBeenCalledWith('b1', '!dm', 'account-1', expect.any(Number));
        waiting.mockReturnValue(false);
        await vi.advanceTimersByTimeAsync(CALL_WATCH_MS);
        expect(manager.liveCalls()).toBe(0);
    });

    it('asks Orbit again about once a minute, and hangs up on a no but not when Orbit cannot say', async () => {
        const { manager, check } = await live();
        await vi.advanceTimersByTimeAsync(CALL_RECHECK_MS - CALL_WATCH_MS);
        expect(check).not.toHaveBeenCalled();
        check.mockResolvedValueOnce({ allowed: false, kind: 'cannot_check', line: '' });
        await vi.advanceTimersByTimeAsync(CALL_WATCH_MS);
        expect(check).toHaveBeenCalledWith('b1', 'call', { signedIn: true, identifier: 'account-1' }, undefined);
        expect(manager.liveCalls()).toBe(1);
        check.mockResolvedValue({ allowed: false, kind: 'refused', code: 'x', line: '' });
        await vi.advanceTimersByTimeAsync(CALL_RECHECK_MS);
        expect(manager.liveCalls()).toBe(0);
    });

    it('asks again before a line typed into the call is answered', async () => {
        const { manager, client, check } = await live();
        await expect(client.callStillAllowed!()).resolves.toBe(true);
        check.mockResolvedValue({ allowed: false, kind: 'refused', code: 'x', line: '' });
        await expect(client.callStillAllowed!()).resolves.toBe(false);
        expect(manager.liveCalls()).toBe(0);
    });

    it('hangs up on the reply limit and on a line it will not answer, for that caller and that call only', async () => {
        const { manager, client, spaceName } = await live();
        await manager.hangUpCall('b1', 'account-2');
        await manager.hangUpHeard('b1', 't1', 'hello');
        expect(manager.liveCalls()).toBe(1);
        client.heardInCall.mockReturnValue(true);
        await manager.hangUpHeard('b1', 't2', 'hello');
        expect(client.heardInCall).toHaveBeenLastCalledWith(spaceName, 't2', 'hello');
        expect(manager.liveCalls()).toBe(0);
        const other = await live();
        await other.manager.hangUpCall('b1', 'account-1');
        expect(other.manager.liveCalls()).toBe(0);
    });
});

describe('BotManager shutdown and memory', () => {
    it('saves what is waiting or on its way before the shared store closes', async () => {
        const { manager } = setup();
        const memory = new PersistentMemory({});
        const order: string[] = [];
        vi.spyOn(memory, 'flushAllPendingSaves').mockImplementation(async () => {
            await Promise.resolve();
            order.push('saved');
        });
        const inner = manager as never as { conversationMemory: unknown; botRegistry: unknown };
        inner.conversationMemory = memory;
        inner.botRegistry = { disconnect: vi.fn().mockImplementation(async () => void order.push('closed')) };
        await manager.shutdown();
        expect(order).toEqual(['saved', 'closed']);
    });

    it('still saves, and finishes, when Bricks cannot leave and the store does not close', async () => {
        const { manager } = setup();
        const memory = new PersistentMemory({});
        const saved = vi.spyOn(memory, 'flushAllPendingSaves').mockResolvedValue(undefined);
        const inner = manager as never as { conversationMemory: unknown; botRegistry: unknown; bots: Map<string, unknown> };
        inner.conversationMemory = memory;
        const never = () => new Promise<void>(() => undefined);
        inner.bots.set('b1', { client: { disconnect: never } });
        inner.botRegistry = { disconnect: never };
        vi.useFakeTimers();
        try {
            let done = false;
            void manager.shutdown().then(() => (done = true));
            await vi.advanceTimersByTimeAsync(3000);
            expect(saved).toHaveBeenCalled();
            // The Brick is given the time of the last save to go, and then the store its own step
            await vi.advanceTimersByTimeAsync(8000);
            expect(done).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not wait past its time for the memory to be left in the shared store', async () => {
        const { manager } = setup();
        const memory = new PersistentMemory({});
        vi.spyOn(memory, 'flushAllPendingSaves').mockResolvedValue(undefined);
        const keep = vi.spyOn(memory, 'keepForNextServer').mockImplementation(() => new Promise<void>(() => undefined));
        (manager as never as { conversationMemory: unknown }).conversationMemory = memory;
        vi.useFakeTimers();
        try {
            let done = false;
            void manager.saveMemoryBeforeStopping().then(() => (done = true));
            await vi.advanceTimersByTimeAsync(5900);
            expect(keep).toHaveBeenCalled();
            expect(done).toBe(false);
            await vi.advanceTimersByTimeAsync(200);
            expect(done).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('saves once more what a Brick slower than its step to leave saved on its way out', async () => {
        const { manager } = setup();
        const memory = new PersistentMemory({});
        const order: string[] = [];
        vi.spyOn(memory, 'flushAllPendingSaves').mockImplementation(async () => void order.push('saved'));
        const inner = manager as never as { conversationMemory: unknown; botRegistry: unknown; bots: Map<string, unknown> };
        inner.conversationMemory = memory;
        inner.bots.set('b1', { client: { disconnect: () => new Promise<void>((gone) => setTimeout(() => (order.push('left'), gone()), 4000)) } });
        inner.botRegistry = { unassignBot: vi.fn().mockResolvedValue(undefined), disconnect: vi.fn().mockImplementation(async () => void order.push('closed')) };
        (manager as never as { aiService: unknown }).aiService = { noteRoomBrick: vi.fn() };
        vi.useFakeTimers();
        try {
            const stopped = manager.shutdown();
            await vi.advanceTimersByTimeAsync(4000);
            await stopped;
            expect(order).toEqual(['saved', 'left', 'saved', 'closed']);
        } finally {
            vi.useRealTimers();
        }
    });

    // Without `exec`, npm's shell takes the container's stop signal and dies, and none of the above ever runs
    it('is started in a way that hands the server the stop signal', () => {
        expect(JSON.parse(readFileSync(`${__dirname}/../package.json`, 'utf8')).scripts.start).toMatch(/^exec /);
    });

    it('sends what is said while it stops as it is said, not after the usual wait', async () => {
        const { manager } = setup();
        const memory = new PersistentMemory({ immediateSaveEnabled: false });
        const saved = vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(true);
        (manager as never as { conversationMemory: unknown }).conversationMemory = memory;
        vi.useFakeTimers();
        try {
            // The stop has begun, and direct messages are still being answered
            await manager.saveMemoryBeforeStopping();
            memory.setUserUuid('b1', 7, 'anna', true);
            memory.addMessage('b1', 7, 'one last thing', 'person', 'bubble');
            await vi.advanceTimersByTimeAsync(0);
            expect(saved).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});
