import { describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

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

/** A shared Brick tells a teammate once, before its answer, that someone else changed what it is told to do. */
describe('a teammate and changed instructions', () => {
    const note = {
        line: 'Omar changed my instructions since we last talked.',
        at: '2026-12-23T05:00:00.000Z',
    };
    const member = (changed: typeof note | undefined) => ({
        allowed: true,
        reason: null,
        user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false },
        member: true,
        ...(changed ? { note: changed } : {}),
    });
    const linesSent = (client: ReturnType<typeof makeClient>) =>
        client.sendMessage.mock.calls.filter((call: unknown[]) => (call[2] as { body?: string }).body === note.line);

    it('says it once, and tells Orbit again while Orbit still gives it', async () => {
        const client = makeClient();
        const deps = makeDeps();
        deps.checkAccess = vi.fn(async () => member(note));
        deps.noteSaid = vi.fn(async () => undefined);
        const bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        await bridge.onEvent(message('again'));
        expect(linesSent(client)).toHaveLength(1);
        expect(linesSent(client)[0][2]).toMatchObject({ msgtype: 'm.notice' });
        expect(deps.noteSaid).toHaveBeenCalledTimes(2);
        expect(deps.noteSaid).toHaveBeenCalledWith(BOT, 'uuid-alice', note.at);
    });

    it('takes a send that Matrix gave no id as not said', async () => {
        const client = makeClient();
        const deps = makeDeps();
        deps.checkAccess = vi.fn(async () => member(note));
        deps.noteSaid = vi.fn(async () => undefined);
        client.sendMessage.mockResolvedValueOnce(undefined);
        const bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(deps.noteSaid).not.toHaveBeenCalled();
        await bridge.onEvent(message('again'));
        expect(linesSent(client)).toHaveLength(2);
        expect(deps.noteSaid).toHaveBeenCalledTimes(1);
    });

    it('keeps a line that could not be sent for the next message', async () => {
        const client = makeClient();
        const deps = makeDeps();
        deps.checkAccess = vi.fn(async () => member(note));
        deps.noteSaid = vi.fn(async () => undefined);
        client.sendMessage.mockRejectedValueOnce(new Error('homeserver away'));
        const bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(deps.noteSaid).not.toHaveBeenCalled();
        await bridge.onEvent(message('again'));
        expect(linesSent(client)).toHaveLength(2);
        expect(deps.noteSaid).toHaveBeenCalledTimes(1);
    });

    it('says nothing when nothing changed', async () => {
        const client = makeClient();
        const deps = makeDeps();
        deps.checkAccess = vi.fn(async () => member(undefined));
        const bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(linesSent(client)).toHaveLength(0);
        expect(deps.reply).toHaveBeenCalled();
    });
});
