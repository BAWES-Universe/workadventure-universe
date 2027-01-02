/**
 * Which bots get voice: only a bot whose configuration says voice is on. Every other bot keeps today's behaviour:
 * a plain "bot" token, no socket to the worker, and game events about audio connections change nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { BotClient } from '../client/BotClient';
import { turnHeard } from '../client/AloudTurn';
import { adminApiService, type BotConfiguration } from '../server/AdminApiService';

const links: { start: ReturnType<typeof vi.fn>; options: any }[] = [];
vi.mock('../voice/VoiceLink', () => ({
    WorkerLink: class {
        options: any;
        start = vi.fn();
        isUp = () => true;
        send = vi.fn(() => true);
        close = vi.fn();
        constructor(options: any) {
            this.options = options;
            links.push(this as never);
        }
    },
}));

const config = (voiceEnabled?: boolean): BotConfiguration => ({ botId: 'abc', voiceEnabled } as unknown as BotConfiguration);

function setup(voiceEnabled?: boolean) {
    const bot = new BotClient({
        botId: 'abc',
        name: 'Echo',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    if (voiceEnabled !== undefined) bot.setFullConfig(config(voiceEnabled));
    const send = vi.fn();
    Object.assign(bot as unknown as { send: unknown }, { send });
    const internals = bot as unknown as { spaces: Map<string, string>; startVoice(): void; handleSubMessage(m: unknown): Promise<void>; generateBotToken(): string };
    internals.spaces.set('space-1', 'room_9');
    return { bot, send, internals };
}

const startEvent = {
    $case: 'privateEvent',
    privateEvent: {
        spaceName: 'space-1',
        receiverUserId: 'room_9',
        sender: { spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Sam' },
        spaceEvent: { event: { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: 'room_3', initiator: false } } },
    },
};

afterEach(() => {
    links.length = 0;
});

describe('BotClient voice', () => {
    it('is a voice bot only when its configuration says voice is on', () => {
        expect(setup().bot.isVoiceBot()).toBe(false);
        expect(setup(false).bot.isVoiceBot()).toBe(false);
        expect(setup(true).bot.isVoiceBot()).toBe(true);
    });

    it('signs a plain bot token for a text-only bot, and a voice token for a voice bot', () => {
        const tags = (t: ReturnType<typeof setup>) => (jwt.decode(t.internals.generateBotToken()) as { tags: string[] }).tags;
        expect(tags(setup())).toEqual(['bot']);
        expect(tags(setup(false))).toEqual(['bot']);
        expect(tags(setup(true))).toEqual(['bot', 'voice-bot']);
    });

    it('lets a voice bot hear a spoken turn only when it is said to the bot, once others are in the bubble (#1220)', async () => {
        const { internals, bot } = setup(true);
        internals.startVoice();
        (bot as unknown as { behavior: unknown }).behavior = { onSpaceUserJoined: vi.fn().mockResolvedValue(undefined) };
        const hears = (bot as unknown as { voice: { hears: (space: string, person: string, text: string) => boolean } }).voice.hears;
        const join = (id: number) => ({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: 'space-1', user: { spaceUserId: `room_${id}`, name: `P${id}`, uuid: `u${id}`, tags: [] } } });
        await internals.handleSubMessage(join(3));
        expect(hears('space-1', 'room_3', 'what time is it')).toBe(true);
        await internals.handleSubMessage(join(4));
        expect(hears('space-1', 'room_3', 'what time is it')).toBe(false);
        expect(hears('space-1', 'room_3', 'Echo, what time is it')).toBe(true);
    });

    it('tells what is said of a person leaving, and of a reply stopped before its end', () => {
        const { internals, bot } = setup(true);
        internals.startVoice();
        const { voice, speech } = bot as unknown as {
            voice: { onPersonLeft(space: string, player: number): void; onPlayed(space: string, segment: string, stopped: boolean, whole: boolean): void };
            speech: { left(space: string, player: number): void; played(segment: string, stopped: boolean, whole: boolean): void };
        };
        const left = vi.spyOn(speech, 'left');
        const played = vi.spyOn(speech, 'played');
        voice.onPersonLeft('space-1', 3);
        voice.onPlayed('space-1', 's1', true, false);
        expect(left).toHaveBeenCalledWith('space-1', 3);
        expect(played).toHaveBeenCalledWith('s1', true, false);
    });

    it('keeps what the worker heard with a held turn and with a line said in a call', async () => {
        const { internals, bot } = setup(true);
        internals.startVoice();
        const seen: unknown[] = [];
        const inner = bot as unknown as {
            behavior: unknown;
            callerIds: Map<string, string>;
            voice: {
                onHeldTurn(space: string, person: string, text: string, heard: object): void;
                speech: { note(person: string, turn: string, speech: unknown): void };
            };
        };
        inner.behavior = { onChatMessage: vi.fn(async () => void seen.push(turnHeard())) };
        inner.voice.onHeldTurn('space-1', 'room_3', 'yes', { startedAt: 5, speech: 'none', speechReported: true });
        expect(seen).toEqual([{ startedAt: 5, speech: 'none', speechReported: true }]);
        inner.voice.speech.note('room_3', '1-1', 'heard');
        expect(bot.spokenSpeechInCall('space-1', '1-1')).toBeUndefined();
        inner.callerIds.set('space-1', 'room_3');
        expect(bot.spokenSpeechInCall('space-1', '1-1')).toEqual({ speech: 'heard', speechReported: true });
    });

    it('does not open a socket to the worker, or answer audio events, for a text-only bot', async () => {
        const { internals, send } = setup(false);
        internals.startVoice();
        await internals.handleSubMessage(startEvent);
        expect(links).toEqual([]);
        expect(send).not.toHaveBeenCalled();
    });

    it('opens the socket to the worker for a voice bot and relays a person\'s start to it', async () => {
        const { internals, send } = setup(true);
        internals.startVoice();
        expect(links).toHaveLength(1);
        expect(links[0].start).toHaveBeenCalled();
        await internals.handleSubMessage(startEvent);
        expect((links[0] as any).send).toHaveBeenCalledWith(expect.objectContaining({ type: 'session.open' }));
        expect((links[0] as any).send).toHaveBeenCalledWith(expect.objectContaining({ type: 'lane.open', participantId: 'room_3', epoch: 1 }));
        // The only thing the game is told: where the audio stands, for that person alone (#1666)
        expect(send.mock.calls.map(([m]) => m.message.privateEvent.spaceEvent.event.$case)).toEqual(['botVoiceStatus']);
    });

    it('tells a person its voice is connecting, naming itself, and takes their mode choice to the worker', async () => {
        const { internals, send } = setup(true);
        internals.startVoice();
        await internals.handleSubMessage(startEvent);
        expect(send).toHaveBeenCalledWith({
            message: {
                $case: 'privateEvent',
                privateEvent: {
                    spaceName: 'space-1',
                    receiverUserId: 'room_3',
                    spaceEvent: { event: { $case: 'botVoiceStatus', botVoiceStatus: { botId: 'abc', botName: 'Echo', state: 'connecting', followUpSeconds: 30, repliesResetAt: '', listening: '', listeningReason: '' } } },
                },
            },
        });
        const choice = (mode: string, tags: string[] = []) => ({
            $case: 'privateEvent',
            privateEvent: {
                spaceName: 'space-1',
                receiverUserId: 'room_9',
                sender: { spaceUserId: 'room_3', uuid: 'u3', tags, name: 'Sam' },
                spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { mode } } },
            },
        });
        await internals.handleSubMessage(choice('type_and_listen'));
        await internals.handleSubMessage(choice('off', ['bot']));
        expect((links[0] as any).send).toHaveBeenCalledWith(expect.objectContaining({ type: 'mode.set', mode: 'type_and_listen', participantId: 'room_3' }));
        expect((links[0] as any).send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'mode.set', mode: 'off' }));
    });

    it('answers a mode choice with nothing for a text-only bot', async () => {
        const { internals, send } = setup(false);
        internals.startVoice();
        await internals.handleSubMessage({
            $case: 'privateEvent',
            privateEvent: {
                spaceName: 'space-1',
                receiverUserId: 'room_9',
                sender: { spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Sam' },
                spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { mode: 'off' } } },
            },
        });
        expect(links).toEqual([]);
        expect(send).not.toHaveBeenCalled();
    });

    it('answers a signal from the worker with a private event to that person only', async () => {
        const { internals, send } = setup(true);
        internals.startVoice();
        await internals.handleSubMessage(startEvent);
        const sessionId = (links[0] as any).send.mock.calls[0][0].sessionId;
        links[0].options.onMessage({ type: 'lane.signal', sessionId, participantId: 'room_3', epoch: 1, signal: { type: 'answer', sdp: 'x' } });
        expect(send).toHaveBeenCalledWith({
            message: {
                $case: 'privateEvent',
                privateEvent: { spaceName: 'space-1', receiverUserId: 'room_3', spaceEvent: { event: { $case: 'webRtcSignal', webRtcSignal: { signal: JSON.stringify({ type: 'answer', sdp: 'x' }) } } } },
            },
        });
    });

    it('tells the person to disconnect when the worker goes down', async () => {
        const { internals, send } = setup(true);
        internals.startVoice();
        await internals.handleSubMessage(startEvent);
        links[0].options.onDown();
        expect(send).toHaveBeenCalledWith({
            message: {
                $case: 'privateEvent',
                privateEvent: { spaceName: 'space-1', receiverUserId: 'room_3', spaceEvent: { event: { $case: 'webRtcDisconnectMessage', webRtcDisconnectMessage: { userId: 'room_9' } } } },
            },
        });
    });

    it('disconnecting answers only when what the calls used was sent, even when the voice was already ended by the socket closing', async () => {
        const { bot, internals } = setup(true);
        internals.startVoice();
        let sent!: () => void;
        const drain = new Promise<void>((resolve) => (sent = resolve));
        (bot as unknown as { voice: { shutdown: () => Promise<void> } }).voice.shutdown = () => drain;
        // The socket to the game closing ends the voice first, then the server being switched off disconnects the bot
        void (bot as unknown as { stopVoice(): Promise<void> }).stopVoice();
        let over = false;
        const done = bot.disconnect().then(() => (over = true));
        await Promise.resolve();
        await Promise.resolve();
        expect(over).toBe(false);
        sent();
        await done;
        expect(over).toBe(true);
    });

    it('a server being switched off can wait for the voice of a bot that already left its call, though nothing holds that bot any more', async () => {
        const { bot, internals } = setup(true);
        internals.startVoice();
        let sent!: () => void;
        const drain = new Promise<void>((resolve) => (sent = resolve));
        (bot as unknown as { voice: { shutdown: () => Promise<void> } }).voice.shutdown = () => drain;
        void (bot as unknown as { stopVoice(): Promise<void> }).stopVoice();
        let over = false;
        const all = BotClient.drained().then(() => (over = true));
        await Promise.resolve();
        await Promise.resolve();
        expect(over).toBe(false);
        sent();
        await all;
        expect(over).toBe(true);
    });

    it('still knows who a reply was for while the stopped voice waits for the worker\u2019s last report', async () => {
        vi.spyOn(adminApiService, 'isConfigured').mockReturnValue(true);
        vi.stubEnv('BOT_SERVICE_TOKEN', 'token');
        // Settled and awaited in `finally`, so a failing assertion never leaves a drain in `BotClient.allDraining`
        let settle: (() => void) | undefined;
        let stopped: Promise<void> | undefined;
        try {
            const { bot, internals } = setup(true);
            internals.startVoice();
            const inner = bot as unknown as { voice: { playerOfSegment?: (id: string) => number | undefined; shutdown: () => Promise<void> }; speech: { playerOfSegment: (id: string) => number | undefined } };
            const voice = inner.voice;
            inner.speech.playerOfSegment = (id) => (id === 's1' ? 7 : undefined);
            voice.shutdown = () => new Promise<void>((resolve) => (settle = resolve));
            stopped = (bot as unknown as { stopVoice(): Promise<void> }).stopVoice();
            expect(voice.playerOfSegment?.('s1')).toBe(7);
        } finally {
            settle?.();
            await stopped;
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
        }
    });

    it('books a call for the person in the bot\u2019s own room, never for someone in another room of the world who has the same number', async () => {
        vi.spyOn(adminApiService, 'isConfigured').mockReturnValue(true);
        vi.stubEnv('BOT_SERVICE_TOKEN', 'token');
        try {
            const { bot, internals } = setup(true);
            // What the behaviour knows is kept by number alone, so the last one told wins
            const byNumber = new Map<number, { uuid: string; logged: boolean }>();
            (bot as unknown as { behavior: unknown }).behavior = {
                onSpaceUserJoined: async (_space: string, user: { id: number; uuid: string; isLogged?: boolean }) => void byNumber.set(user.id, { uuid: user.uuid, logged: user.isLogged === true }),
                onSpaceUserLeft: async () => undefined,
                getTalker: (id: number) => {
                    const one = byNumber.get(id);
                    return one ? { userId: one.uuid, isGuest: !one.logged } : null;
                },
            };
            (internals as unknown as { spaces: Map<string, string> }).spaces.set('allWorldUser', 'room_9');
            internals.startVoice();
            const join = (spaceUserId: string, uuid: string, isLogged: boolean) =>
                internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: 'allWorldUser', user: { spaceUserId, name: uuid, uuid, isLogged, tags: [] } } });
            // The same number in this room (room_) and in another room of the world (other_room_), told in either order
            await join('room_7', 'uuid-here', true);
            await join('other_room_7', 'uuid-elsewhere', false);
            const talkerOf = (bot as unknown as { voice: { talkerOf: (id: number) => { userId: string; isGuest: boolean } | null } }).voice.talkerOf;
            expect(talkerOf(7)).toEqual({ userId: 'uuid-here', isGuest: false });
            // Leaving the world takes them out
            await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: 'allWorldUser', spaceUserId: 'room_7' } });
            expect(talkerOf(7)).toBeNull();
        } finally {
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
        }
    });

    it('closes the socket to the worker when the bot disconnects', () => {
        const { bot, internals } = setup(true);
        internals.startVoice();
        bot.disconnect();
        expect((links[0] as any).close).toHaveBeenCalled();
    });
});

describe('BotClient in a meeting room', () => {
    const areas = [{ id: 'a1', x: 0, y: 0, width: 300, height: 300, roomKey: 'Board' }];
    type Internals = ReturnType<typeof setup>['internals'] & {
        meeting: { owns(space: string): boolean } | null;
        emitJoinSpace: (...args: unknown[]) => Promise<string>;
        emitLeaveSpace: (...args: unknown[]) => Promise<void>;
        joinMeetingSpace(space: string): Promise<boolean>;
        leaveMeetingSpace(space: string): Promise<void>;
        mayChat(space: string, sender: number, message: object): Promise<boolean>;
        behavior: unknown;
    };

    it('keeps no meeting-room code for a text-only bot, even when the map has meeting rooms', () => {
        const { bot, internals } = setup(false);
        bot.setMeetingAreas(areas, 'http://play.example.test/room');
        internals.startVoice();
        expect((internals as Internals).meeting).toBeNull();
    });

    it('joins a meeting room\'s space as itself, shows as in a meeting, and leaves it again', async () => {
        const { bot, internals, send } = setup(true);
        bot.setMeetingAreas(areas, 'http://play.example.test/room');
        internals.startVoice();
        const inner = internals as Internals;
        const emitJoinSpace = vi.fn().mockResolvedValue('room_9');
        inner.emitJoinSpace = emitJoinSpace;
        inner.emitLeaveSpace = vi.fn().mockResolvedValue(undefined);

        expect(await inner.joinMeetingSpace('area__board')).toBe(true);
        // The same media settings a player's browser joins a meeting with
        expect(emitJoinSpace).toHaveBeenCalledWith('area__board', expect.anything(), ['cameraState', 'microphoneState', 'screenShareState']);
        expect(internals.spaces.get('area__board')).toBe('room_9');
        const statuses = () => send.mock.calls.map(([m]) => m.message).filter((m) => m.$case === 'setPlayerDetailsMessage').map((m) => m.setPlayerDetailsMessage.availabilityStatus);
        expect(statuses()).toEqual([11]);

        await inner.leaveMeetingSpace('area__board');
        expect(internals.spaces.has('area__board')).toBe(false);
        expect(statuses()).toEqual([11, 1]);
    });

    it('shows as online again when the game removes it from the room, or when it leaves every space', async () => {
        const { internals, send } = setup(true);
        const inner = internals as Internals & { handleLeaveSpaceRequest(r: { spaceName: string }): Promise<void>; leaveSpace(space: string): Promise<void> };
        const behavior = { onSpaceLeft: vi.fn() };
        const spaceLeft = vi.fn();
        inner.behavior = behavior;
        inner.meeting = { owns: (space: string) => space === 'area__board', spaceLeft } as never;
        inner.emitLeaveSpace = vi.fn().mockResolvedValue(undefined);
        const statuses = () => send.mock.calls.map(([m]) => m.message).filter((m) => m.$case === 'setPlayerDetailsMessage').map((m) => m.setPlayerDetailsMessage.availabilityStatus);

        // The game removes the bot (for example after a rights change)
        internals.spaces.set('area__board', 'room_9');
        await inner.handleLeaveSpaceRequest({ spaceName: 'area__board' });
        expect(spaceLeft).toHaveBeenCalledWith('area__board');
        expect(statuses()).toEqual([1]);

        // Leaving every space (the behaviour arrives somewhere) also ends the meeting
        internals.spaces.set('area__board', 'room_9');
        await inner.leaveSpace('area__board');
        expect(spaceLeft).toHaveBeenCalledTimes(2);
        expect(statuses()).toEqual([1, 1]);
        // The room was never the behaviour's
        expect(behavior.onSpaceLeft).not.toHaveBeenCalled();

        // A bubble is still the behaviour's, and does not touch the bot's availability
        internals.spaces.set('proximity-1', 'room_1');
        await inner.leaveSpace('proximity-1');
        expect(behavior.onSpaceLeft).toHaveBeenCalledWith('proximity-1');
        expect(statuses()).toEqual([1, 1]);
    });

    it('does not join, and says so, when the game refuses', async () => {
        const { bot, internals } = setup(true);
        bot.setMeetingAreas(areas, 'http://play.example.test/room');
        internals.startVoice();
        const inner = internals as Internals;
        inner.emitJoinSpace = vi.fn().mockRejectedValue(new Error('this area is limited to other roles'));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(await inner.joinMeetingSpace('area__board')).toBe(false);
        expect(internals.spaces.has('area__board')).toBe(false);
    });

    it('keeps the meeting room away from the bot\'s behaviour and chat: it only takes part in the audio', async () => {
        const { internals } = setup(true);
        const inner = internals as Internals;
        const behavior = { onSpaceUserJoined: vi.fn(), onSpaceUserLeft: vi.fn(), onSpaceLeft: vi.fn() };
        inner.behavior = behavior;
        inner.meeting = { owns: (space: string) => space === 'area__board' };
        const person = { spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Sam' };
        await internals.handleSubMessage({ $case: 'initSpaceUsersMessage', initSpaceUsersMessage: { spaceName: 'area__board', users: [person] } });
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: 'area__board', user: person } });
        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: 'area__board', spaceUserId: 'room_3' } });
        expect(behavior.onSpaceUserJoined).not.toHaveBeenCalled();
        expect(behavior.onSpaceUserLeft).not.toHaveBeenCalled();
        expect(await inner.mayChat('area__board', 3, {})).toBe(false);
    });

    it('works like a bubble for who is spoken to: with two people in the room only the bot\'s name is for it, and "stop" can apply', async () => {
        const { bot, internals } = setup(true);
        const inner = internals as Internals & { voice: { hears?: (s: string, p: string, t: string) => boolean } | null };
        inner.behavior = { onSpaceUserJoined: vi.fn(), onSpaceUserLeft: vi.fn(), onSpaceLeft: vi.fn() };
        inner.meeting = { owns: (space: string) => space === 'area__board' };
        internals.startVoice();
        const one = { spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Sam' };
        const two = { spaceUserId: 'room_4', uuid: 'u4', tags: [], name: 'Sara' };
        const hears = (text: string) => inner.voice!.hears!('area__board', 'room_3', text);
        // Alone with the bot, everything is for it
        await internals.handleSubMessage({ $case: 'initSpaceUsersMessage', initSpaceUsersMessage: { spaceName: 'area__board', users: [one] } });
        expect(hears('what time is lunch')).toBe(true);
        // A second person comes in: talk between them is not for the bot, its name is
        await internals.handleSubMessage({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: 'area__board', user: two } });
        expect(hears('what time is lunch')).toBe(false);
        expect(hears('Echo, what time is lunch')).toBe(true);
        vi.spyOn(bot, 'isVoiceBot').mockReturnValue(true);
        expect(bot.mayEndFollowUp('area__board', 3)).toBe(true);
        // They leave: alone again
        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: 'area__board', spaceUserId: 'room_4' } });
        expect(hears('what time is lunch')).toBe(true);
    });
});

describe('a call whose caller is refused a spoken reply (#2004)', () => {
    it.each(['onPaused', 'onStaysText'] as const)('is hung up on %s, and a bubble is not', async (signal) => {
        const call = new BotClient({ botId: 'abc', name: 'Echo', roomUrl: 'http://play.example.test/_/global/x', pusherUrl: 'http://play.example.test', position: { x: 0, y: 0 }, viewport: { top: 0, bottom: 1, left: 0, right: 1 }, characterTextureIds: [], callOnly: true });
        const bubble = setup(true);
        for (const bot of [call, bubble.bot]) {
            if (bot === call) bot.setFullConfig(config(true));
            Object.assign(bot as unknown as { send: unknown }, { send: vi.fn() });
            (bot as unknown as { startVoice(): void }).startVoice();
            const over = vi.fn();
            bot.onCallOver = over;
            (bot as unknown as { voice: Record<typeof signal, (space: string) => void> }).voice[signal]('space-1');
            await new Promise((resolve) => setImmediate(resolve));
            expect(over).toHaveBeenCalledTimes(bot === call ? 1 : 0);
        }
    });
});
