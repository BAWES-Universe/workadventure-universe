/**
 * What a person says to a voice bot (#1664). The words reach the person alone, as a private draft; when they finish,
 * the person's own game sends one chat line that says it was spoken to this bot. Every other bot in the bubble shows
 * the line but does not take it for a new request, and the bot it is for answers it once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/node';
import { callSpaceName } from '../../libs/shared-utils/src/Space/callSpaceName';
import type { BotAttention } from '../client/BotAttention';
import type { VoiceCalls } from '../voice/VoiceCalls';
import { BotClient } from '../client/BotClient';
import type { BotConfiguration } from '../server/AdminApiService';

vi.mock('@sentry/node', async (importOriginal) => {
    const original = await importOriginal<typeof import('@sentry/node')>();
    return { ...original, metrics: { ...original.metrics, count: vi.fn() }, captureException: vi.fn() };
});

const links: { options: any; send: ReturnType<typeof vi.fn> }[] = [];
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

const SPACE = 'space-1';

function line(senderUserId: string, message: string, spoken?: { botId: string; turnId: string }) {
    return {
        $case: 'publicEvent',
        publicEvent: {
            spaceName: SPACE,
            senderUserId,
            spaceEvent: { event: { $case: 'spaceMessage', spaceMessage: { name: 'Khalid', message, ...(spoken ? { spoken } : {}) } } },
        },
    };
}

function setup(botId: string, voiceEnabled: boolean) {
    const bot = new BotClient({
        botId,
        name: 'Nora',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    bot.setFullConfig({ botId, voiceEnabled } as unknown as BotConfiguration);
    const behavior = {
        onChatMessage: vi.fn().mockResolvedValue(undefined),
        getPersonForAccess: vi.fn().mockReturnValue({ signedIn: true, identifier: 'khalid@example.test' }),
        isPersonKnown: vi.fn().mockReturnValue(true),
        onPlayerLeft: vi.fn(),
        onSpaceUserJoined: vi.fn().mockResolvedValue(undefined),
    };
    const send = vi.fn();
    Object.assign(bot as unknown as { send: unknown; behavior: unknown }, { send, behavior });
    const internals = bot as unknown as { spaces: Map<string, string>; startVoice(): void; handleSubMessage(m: unknown): Promise<void> };
    internals.spaces.set(SPACE, 'room_9');
    const receive = (message: unknown) => internals.handleSubMessage(message);
    return { bot, behavior, send, internals, receive };
}

/** A voice bot with a person talking to it, the way the game sets one up. */
async function voiceBot(botId = 'voice-1', company = false) {
    const t = setup(botId, true);
    t.internals.startVoice();
    await t.receive({
        $case: 'initSpaceUsersMessage',
        initSpaceUsersMessage: { spaceName: SPACE, users: [{ spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Khalid' }, ...(company ? [{ spaceUserId: 'room_4', uuid: 'u4', tags: [], name: 'Sara' }] : [])] },
    });
    await t.receive({
        $case: 'privateEvent',
        privateEvent: {
            spaceName: SPACE,
            receiverUserId: 'room_9',
            sender: { spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Khalid' },
            spaceEvent: { event: { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: 'room_3', initiator: false } } },
        },
    });
    const sessionId = links[0].send.mock.calls[0][0].sessionId as string;
    const worker = (m: object) => links[0].options.onMessage({ sessionId, participantId: 'room_3', epoch: 1, ...m });
    const voice = (t.bot as unknown as { voice: VoiceCalls }).voice;
    voice.checkAddressed = () => ({ outcome: 'send', reason: 'addressed' });
    voice.sideTalkCheck = () => true;
    return { ...t, worker, voice };
}

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    links.length = 0;
    vi.restoreAllMocks();
});

describe('a voice bot shows a person what it hears, to them only', () => {
    it('sends the words so far as a private event to that person, naming the bot', async () => {
        const t = await voiceBot();
        t.send.mockClear();
        t.worker({ type: 'user.partial', turnId: '1-1', text: 'Actually which of them' });
        expect(t.send).toHaveBeenCalledTimes(1);
        expect(t.send).toHaveBeenCalledWith({
            message: {
                $case: 'privateEvent',
                privateEvent: {
                    spaceName: SPACE,
                    receiverUserId: 'room_3',
                    spaceEvent: {
                        event: {
                            $case: 'botVoiceDraft',
                            botVoiceDraft: { botId: 'voice-1', botName: 'Nora', turnId: '1-1', state: 'live', text: 'Actually which of them', reason: '' },
                        },
                    },
                },
            },
        });
    });

    it('drops the line that waits for their yes when they turn their microphone off', async () => {
        const t = await voiceBot();
        t.voice.canPostSpeech = () => true;
        t.voice.checkAddressed = () => ({ outcome: 'review', reason: 'uncertain' });
        t.worker({ type: 'user.partial', turnId: '1-1', text: 'open the door' });
        t.worker({ type: 'user.turn', turnId: '1-1', outcome: 'final', text: 'open the door', audioMs: 1000 });
        const update = (updateMask: string[], microphoneState: boolean) =>
            t.receive({ $case: 'updateSpaceUserMessage', updateSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_3', microphoneState }, updateMask } });
        const states = () => t.send.mock.calls.map(([m]) => (m as any).message.privateEvent?.spaceEvent.event.botVoiceDraft?.state).filter(Boolean);

        // Another change of theirs leaves the line where it is
        await update(['cameraState'], false);
        expect(states().at(-1)).toBe('review');
        await update(['microphoneState'], false);
        expect(states().at(-1)).toBe('cleared');
    });

    it('says why words were lost, and sends nothing in the space for everyone', async () => {
        const t = await voiceBot();
        t.send.mockClear();
        t.worker({ type: 'user.turn', turnId: '1-1', outcome: 'lost', reason: 'cap', text: 'one two three', audioMs: 180000 });
        expect(t.send.mock.calls.map(([m]) => m.message.$case)).toEqual(['privateEvent']);
        expect(t.send.mock.calls[0][0].message.privateEvent.spaceEvent.event.botVoiceDraft).toMatchObject({ state: 'lost', reason: 'cap', text: 'one two three' });
    });
});

describe('a spoken line is for the bot that heard it', () => {
    it('is answered by that bot once, however many times it arrives', async () => {
        const t = await voiceBot();
        t.voice.canPostSpeech = () => true;
        t.worker({ type: 'user.turn', turnId: '1-1', outcome: 'final', text: 'Actually which of them replied', audioMs: 1800 });
        await t.receive(line('room_3', 'Actually which of them replied', { botId: 'voice-1', turnId: '1-1' }));
        await t.receive(line('room_3', 'Actually which of them replied', { botId: 'voice-1', turnId: '1-1' }));
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(1);
        expect(t.behavior.onChatMessage.mock.calls[0][1]).toBe('Actually which of them replied');
    });

    it('takes a Send of words that were offered back, although someone else spoke since its last answer', async () => {
        const t = await voiceBot('voice-1', true);
        t.voice.canPostSpeech = () => true;
        const attention = (t.bot as unknown as { attention: BotAttention }).attention;
        attention.personJoined(SPACE, 3);
        attention.personJoined(SPACE, 4);
        attention.answered(SPACE, 3);
        t.worker({ type: 'user.turn', turnId: '1-1', outcome: 'lost', reason: 'cap', text: 'and tomorrow?', audioMs: 1800 });
        await new Promise((resolve) => setTimeout(resolve, 5));
        attention.spoke(SPACE, 4);
        await t.receive(line('room_3', 'and tomorrow?', { botId: 'voice-1', turnId: '1-1' }));
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(1);
    });

    it('is an ordinary line when the bot never heard those words, so a made-up mark gains nothing', async () => {
        const t = await voiceBot();
        await t.receive(line('room_3', 'something typed', { botId: 'voice-1', turnId: '9-9' }));
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(1);
    });

    it('is only shown, never taken as a request, by a text-only bot in the same bubble', async () => {
        const t = setup('text-1', false);
        await t.receive(line('room_3', 'Actually which of them replied', { botId: 'voice-1', turnId: '1-1' }));
        expect(t.behavior.onChatMessage).not.toHaveBeenCalled();
        // Its own typed lines are still answered
        await t.receive(line('room_3', 'typed hello'));
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(1);
    });

    it('is only shown by another voice bot too', async () => {
        const t = await voiceBot('voice-2');
        await t.receive(line('room_3', 'for the other one', { botId: 'voice-1', turnId: '1-1' }));
        expect(t.behavior.onChatMessage).not.toHaveBeenCalled();
    });

    it('does not make a text-only bot treat a line marked for itself as spoken: it has no ears', async () => {
        const t = setup('text-1', false);
        await t.receive(line('room_3', 'typed with a mark', { botId: 'text-1', turnId: '1-1' }));
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(1);
    });

    it('answers typed lines as before', async () => {
        const t = await voiceBot();
        await t.receive(line('room_3', 'hello'));
        await t.receive(line('room_3', 'hello'));
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(2);
    });
    describe('telling a card that the answer was said out loud (#1661)', () => {
        it('notes a line that was said to this bot and let through, once', async () => {
            const t = await voiceBot();
            await t.receive(line('room_3', 'jazz please', { botId: 'voice-1', turnId: '2-1' }));
            expect(t.bot.takeSpoken(SPACE, 3)).toBe(true);
            expect(t.bot.takeSpoken(SPACE, 3)).toBe(false);
        });

        it('does not note a line the bot did not hear, so a typed answer after it is not called spoken', async () => {
            const t = await voiceBot();
            (t.bot as unknown as { attention: { hears: () => boolean } }).attention.hears = () => false;
            await t.receive(line('room_3', 'talking to Sara', { botId: 'voice-1', turnId: '2-2' }));
            expect(t.bot.takeSpoken(SPACE, 3)).toBe(false);
        });

        it('forgets what was said out loud when the person types next', async () => {
            const t = await voiceBot();
            await t.receive(line('room_3', 'jazz please', { botId: 'voice-1', turnId: '2-3' }));
            await t.receive(line('room_3', 'or something typed'));
            expect(t.bot.takeSpoken(SPACE, 3)).toBe(false);
        });

        it('tells a spoken line from a typed one without using up the answer a card needs', async () => {
            const t = await voiceBot();
            await t.receive(line('room_3', 'jazz please', { botId: 'voice-1', turnId: '2-4' }));
            expect(t.bot.saidOutLoud(SPACE, 3)).toBe(true);
            expect(t.bot.saidOutLoud(SPACE, 3)).toBe(true);
            expect(t.bot.takeSpoken(SPACE, 3)).toBe(true);
            await t.receive(line('room_3', 'jazz please', { botId: 'voice-1', turnId: '2-5' }));
            await t.receive(line('room_3', 'stop'));
            expect(t.bot.saidOutLoud(SPACE, 3)).toBe(false);
        });
    });
});

describe('spoken preflight and a deliberate review Send', () => {
    const final = { type: 'user.turn', turnId: '1-1', outcome: 'final', text: 'SYNTHETIC_VOICE_MARKER_379', audioMs: 800 };
    const yes = { outcome: 'send', reason: 'addressed' } as const;
    const allowed = { allowed: true, kind: 'allowed' };
    const person = { spaceUserId: 'room_3', uuid: 'u3', tags: [], name: 'Khalid' };
    const confirm = {
        $case: 'privateEvent',
        privateEvent: {
            spaceName: SPACE, receiverUserId: 'room_9', sender: person,
            spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { mode: '', confirmVoiceTurn: '1-1' } } },
        },
    };

    it.each(['refused', 'cannot_check', 'unknown', 'missing_gate'])('keeps %s access private and never asks the addressed model', async (kind) => {
        const t = await voiceBot('voice-1', true);
        const check = vi.fn().mockResolvedValue({ allowed: false, kind, line: 'access denied' });
        if (kind !== 'missing_gate') t.bot.setAccessGate({ check } as never);
        t.behavior.isPersonKnown.mockReturnValue(kind !== 'unknown');
        t.voice.checkAddressed = vi.fn(() => yes);
        // With company here a line without the bot's name stops before access is asked at all
        t.voice.hears = () => true;
        const chat = vi.spyOn(t.bot, 'sendChatMessage');
        t.worker(final);
        // A person the game has not named yet is waited for first
        await vi.waitFor(() => expect(t.send.mock.calls.at(-1)?.[0]?.message?.privateEvent?.spaceEvent?.event?.botVoiceDraft?.state).toBe('cleared'), { timeout: 10_000 });
        expect(t.voice.checkAddressed).not.toHaveBeenCalled();
        // The speaker is told why, and nobody else: every chat line that goes out is for them alone
        const lines = t.send.mock.calls.map((call) => call[0]?.message?.publicEvent?.spaceEvent?.event?.spaceMessage).filter(Boolean);
        if (kind === 'refused' || kind === 'cannot_check') {
            expect(chat).toHaveBeenCalledWith(SPACE, 'access denied', 3);
            expect(lines).toEqual([expect.objectContaining({ message: 'access denied', onlyFor: 'room_3' })]);
        } else {
            expect(chat).not.toHaveBeenCalled();
            expect(lines).toEqual([]);
        }
        expect(JSON.stringify(check.mock.calls)).not.toContain(final.text);
        expect(JSON.stringify(t.send.mock.calls)).not.toContain(final.text);
        expect(t.voice.acceptSpoken(SPACE, 'room_3', '1-1', final.text)).toBe('unknown');
    });

    // Opus read of #2329, L2: a first spoken line just after joining waits for the game to say who it is, as a typed one does
    it('waits a moment for a person the game has not named yet, instead of dropping their first line without a word', async () => {
        const t = await voiceBot('voice-1', true);
        const check = vi.fn().mockResolvedValue(allowed);
        t.bot.setAccessGate({ check } as never);
        t.behavior.isPersonKnown.mockReset().mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true);
        t.voice.hears = () => true;
        t.worker(final);
        await vi.waitFor(() => expect(t.send.mock.calls.at(-1)?.[0]?.message?.privateEvent?.spaceEvent?.event?.botVoiceDraft?.state).toBe('final'));
        expect(check).toHaveBeenCalledTimes(1);
    });

    it('applies meeting, call ownership and caller rules before disclosure', async () => {
        const t = await voiceBot('voice-1', true);
        const own = callSpaceName({ botId: 'voice-1', callerUuid: 'u3', callId: 'n1' });
        const foreign = callSpaceName({ botId: 'other', callerUuid: 'u3', callId: 'n2' });
        const internal = t.bot as unknown as { meeting: { owns(name: string): boolean }; callerIds: Map<string, string> };
        internal.meeting = { owns: (space) => space === SPACE };
        const check = vi.fn().mockResolvedValue(allowed);
        t.bot.setAccessGate({ check } as never);
        expect(await t.voice.canPostSpeech(SPACE, 'room_3')).toBe(false);
        expect(await t.voice.canPostSpeech(own, 'room_3')).toBe(false);
        internal.callerIds.set(own, 'room_3');
        internal.callerIds.set(foreign, 'room_3');
        expect(await t.voice.canPostSpeech(foreign, 'room_3')).toBe(false);
        expect(await t.voice.canPostSpeech(own, 'room_4')).toBe(false);
        expect(await t.voice.canPostSpeech(own, 'room_3')).toBe(true);
        expect(check).not.toHaveBeenCalled();
    });

    it('does not pass a previous occupant’s grant or private question to a reused player id', async () => {
        const t = await voiceBot();
        const { attention } = t.bot as unknown as { attention: BotAttention };
        attention.personJoined(SPACE, 4);
        attention.listenGranted(SPACE, 3);
        attention.replied(SPACE, 3, 'What did you mean?');
        expect(t.voice.replyFacts?.(SPACE, 'room_3').askedQuestion).toBe(true);
        await t.receive({
            $case: 'initSpaceUsersMessage',
            initSpaceUsersMessage: { spaceName: SPACE, users: [{ ...person, uuid: 'new-person', name: 'New person' }] },
        });
        expect(t.voice.replyFacts?.(SPACE, 'room_3')).toEqual({ askedQuestion: false, secondsSinceReply: null });
        expect(attention.attention(SPACE, 3, 'go on', true)).toBe('ignored');
    });

    it('a partial or rejected name cannot reopen a closed window', async () => {
        const t = await voiceBot('voice-1', true);
        const { attention } = t.bot as unknown as { attention: BotAttention };
        attention.personJoined(SPACE, 4);
        attention.ended(SPACE, 3);
        t.voice.canPostSpeech = () => true;
        t.voice.checkAddressed = vi.fn(() => ({ outcome: 'clear', reason: 'not_addressed' } as const));
        t.worker({ type: 'user.partial', turnId: '1-1', text: 'Nora' });
        t.worker({ ...final, text: 'Nora is sitting beside us.' });
        attention.answered(SPACE, 3);
        expect(attention.attention(SPACE, 3, 'go on', true)).toBe('ignored');
        expect(t.voice.checkAddressed).toHaveBeenCalledTimes(1);
        t.worker({ ...final, turnId: '1-2', text: 'go on' });
        expect(t.voice.checkAddressed).toHaveBeenCalledTimes(1);
    });

    it('keeps quoted words out of debug logs, exception captures and decision metrics', async () => {
        const t = await voiceBot('voice-1', true);
        const count = vi.mocked(Sentry.metrics.count).mockClear();
        const capture = vi.mocked(Sentry.captureException).mockClear();
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.stubEnv('ENABLE_BOT_DEBUG', 'true');
        try {
            t.voice.canPostSpeech = () => true;
            t.voice.hears = () => true;
            t.voice.checkAddressed = async () => { throw new Error(final.text); };
            t.worker(final);
            await vi.waitFor(() => expect(count).toHaveBeenCalledWith('voice.addressed', 1, { attributes: { reason: 'unavailable' } }));
            expect(capture).not.toHaveBeenCalled();
            const logged = [count.mock.calls, error.mock.calls, vi.mocked(console.log).mock.calls, vi.mocked(console.warn).mock.calls];
            expect(JSON.stringify(logged)).not.toContain(final.text);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each(['isSummonedBy', 'isBusyWith'])('still checks eligible speech during %s', async (why) => {
        const t = await voiceBot('voice-1', true);
        const { attention } = t.bot as unknown as { attention: BotAttention };
        attention.personJoined(SPACE, 4);
        Object.assign(t.behavior, { [why]: () => true });
        t.voice.canPostSpeech = () => true;
        t.voice.checkAddressed = vi.fn(() => ({ outcome: 'clear', reason: 'not_addressed' } as const));
        t.worker(final);
        expect(t.voice.checkAddressed).toHaveBeenCalledTimes(1);
        expect(t.voice.acceptSpoken(SPACE, 'room_3', final.turnId, final.text)).toBe('unknown');
    });

    it.each([true, false])('uses fresh intent after expiry with a real receipt, return access allowed = %s', async (allowReturn) => {
        const t = await voiceBot('voice-1', true);
        const { attention } = t.bot as unknown as { attention: BotAttention };
        attention.personJoined(SPACE, 4);
        attention.listenGranted(SPACE, 3);
        const check = vi.fn().mockResolvedValue(allowed);
        t.bot.setAccessGate({ check } as never);
        t.voice.checkAddressed = vi.fn(() => ({ outcome: 'review', reason: 'uncertain' } as const));
        const lastState = () => t.send.mock.calls.at(-1)?.[0]?.message?.privateEvent?.spaceEvent?.event?.botVoiceDraft?.state;
        t.worker(final);
        await vi.waitFor(() => expect(lastState()).toBe('review'));
        attention.useFollowUpSeconds(0);
        expect(attention.attention(SPACE, 3, final.text, true)).toBe('ignored');
        await t.receive(confirm);
        await vi.waitFor(() => expect(lastState()).toBe('confirmed'));
        expect(t.behavior.onChatMessage).not.toHaveBeenCalled();
        if (!allowReturn) check.mockResolvedValue({ kind: 'refused', allowed: false, line: 'access denied' });
        const post = line('room_3', final.text, { botId: 'voice-1', turnId: final.turnId });
        await t.receive(post);
        await t.receive(post);
        expect(t.behavior.onChatMessage).toHaveBeenCalledTimes(allowReturn ? 1 : 0);
        expect(t.voice.checkAddressed).toHaveBeenCalledTimes(1);
    });
});
