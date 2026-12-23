/**
 * Hold to talk: what a person recorded by holding the bot's button reaches the bot's own hearing and nothing else. Nothing is
 * played, shared or sent to a call for it, and the words follow the rule for spoken turns.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { BotClient } from '../client/BotClient';
import type { HeldAnswer, HeldRequest } from '../voice/HeldTalk';
import { hearAtWorker, workerHearUrl } from '../voice/HeldTalk';
import { VoiceCalls, type GameSide } from '../voice/VoiceCalls';
import type { ToWorker, VoiceDraft } from '../voice/protocol';
import type { SpeakingNow, VoiceSettings } from '../voice/VoiceSettings';

vi.mock('../voice/VoiceLink', () => ({
    WorkerLink: class {
        start = vi.fn();
        isUp = () => true;
        send = vi.fn(() => true);
        close = vi.fn();
    },
}));

const SPACE = 'proximity-1';
const BOT = 'room_9';
/** One second of audio. */
const SECOND = 16_000;

const speaking = (turnSeconds?: number): SpeakingNow => ({
    speaks: true,
    signature: 's',
    providers: { recognition: { providerId: 'ears', owner: true }, speech: { providerId: 'voice', owner: false } },
    profile: { recognitionModel: 'm', speechModel: 't', voiceId: 'v', expression: 'natural' },
    ...(turnSeconds ? { turnSeconds } : {}),
});

function settingsOf(turnSeconds?: number): VoiceSettings {
    return {
        active: vi.fn(async () => speaking(turnSeconds)),
        sessionSettings: vi.fn(async () => ({ recognition: { adapter: 'deepgram', model: 'm', key: 'k' }, speech: { adapter: 'x', model: 't', voiceId: 'v' }, expression: 'natural' as const })),
        report: vi.fn(),
    };
}

const held = (bytes: number, sender: { spaceUserId?: string; tags?: string[] } = {}, receiver = BOT) =>
    ({
        spaceName: SPACE,
        receiverUserId: receiver,
        sender: { spaceUserId: 'room_7', uuid: 'uuid-7', tags: [], name: 'p', ...sender },
        spaceEvent: { event: { $case: 'voiceHeld', voiceHeld: { audio: new Uint8Array(bytes).fill(1) } } },
    } as unknown as PrivateEventPusherToFront);

const person = (id: string) => ({ spaceUserId: id, uuid: `uuid-${id}`, tags: [], name: id } as never);

function setup(options: { answer?: HeldAnswer; turnSeconds?: number; group?: boolean } = {}) {
    const sent: ToWorker[] = [];
    const drafts: [string, VoiceDraft][] = [];
    const signals: unknown[] = [];
    const statuses: unknown[] = [];
    const game: GameSide = {
        botSpaceUserId: (space) => (space === SPACE ? BOT : undefined),
        sendSignal: (...args) => signals.push(args),
        sendDisconnect: (...args) => signals.push(args),
        sendStart: (...args) => signals.push(args),
        sendDraft: (_space, to, draft) => drafts.push([to, draft]),
        sendStatus: (...args) => statuses.push(args),
    };
    const settings = settingsOf(options.turnSeconds);
    const calls = new VoiceCalls('bot-1', game, () => ({ isUp: () => true, send: (m) => (sent.push(m), true), close: vi.fn() }), undefined, settings);
    calls.groupGate = true;
    calls.hears = vi.fn(() => false);
    const hearClip = vi.fn(async (_request: HeldRequest): Promise<HeldAnswer> => options.answer ?? { ok: true, text: 'open the door' });
    calls.hearClip = hearClip;
    const meter = { add: vi.fn() };
    calls.meter = meter as never;
    calls.spaceUserJoined(SPACE, person('room_7'));
    if (options.group) calls.spaceUserJoined(SPACE, person('room_8'));
    return { calls, sent, drafts, signals, statuses, settings, hearClip, meter };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('a held clip', () => {
    it('reaches only the hearing and the person who said it: nothing is sent to the worker link, a call or anyone else', async () => {
        const s = setup({ group: true });
        const before = { sent: s.sent.length, statuses: s.statuses.length };
        s.calls.handlePrivateEvent(held(2 * SECOND));
        await settled();
        expect(s.hearClip).toHaveBeenCalledTimes(1);
        expect(s.hearClip.mock.calls[0][0].audio).toHaveLength(2 * SECOND);
        // No session, lane, room, mode or speech: nothing that carries audio or words to the bubble, a meeting or a broadcast
        expect(s.sent.length).toBe(before.sent);
        expect(s.signals).toEqual([]);
        expect(s.statuses.length).toBe(before.statuses);
        expect(s.drafts).toEqual([['room_7', { turnId: expect.stringMatching(/^held-/), state: 'final', text: 'open the door' }]]);
        // The hold is the ask: neither the group's keep-listening gate nor the name is needed
        expect(s.calls.hears).not.toHaveBeenCalled();
        expect(s.meter.add).toHaveBeenCalledWith(expect.objectContaining({ part: 'hearing', ms: 2000, owner: true }));
        expect(s.settings.report).toHaveBeenCalledWith('ears', 'recognition', { ok: true });
        // And it is a spoken turn like any other: taken once, only with the words the bot heard
        const turnId = s.drafts[0][1].turnId;
        expect(s.calls.saidByHolding(SPACE, 'room_7', turnId)).toBe(true);
        expect(s.calls.acceptSpoken(SPACE, 'room_7', turnId, 'open the door')).toBe('new');
        expect(s.calls.acceptSpoken(SPACE, 'room_7', turnId, 'open the door')).toBe('duplicate');
        expect(s.calls.saidByHolding(SPACE, 'room_8', turnId)).toBe(false);
    });

    it.each([
        ['from a bot', held(SECOND, { tags: ['bot'] })],
        ['meant for someone else', held(SECOND, {}, 'room_8')],
        ['from someone who is not in the bubble', held(SECOND, { spaceUserId: 'room_99' })],
        ['with nothing in it', held(0)],
    ])('is not heard when it is %s', async (_name, event) => {
        const s = setup();
        s.calls.handlePrivateEvent(event);
        await settled();
        expect(s.hearClip).not.toHaveBeenCalled();
        expect(s.drafts).toEqual([]);
    });

    it('is not heard from someone who chose not to speak to the bot, and they are told nothing was sent', async () => {
        const s = setup();
        s.calls.handlePrivateEvent({
            spaceName: SPACE,
            receiverUserId: BOT,
            sender: { spaceUserId: 'room_7', uuid: 'uuid-7', tags: [], name: 'p' },
            spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { mode: 'type_and_listen', listen: '', stopSpeaking: '' } } },
        } as unknown as PrivateEventPusherToFront);
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.hearClip).not.toHaveBeenCalled();
        expect(s.drafts.map(([, d]) => [d.state, d.text])).toEqual([['lost', '']]);
    });

    it('cannot claim more talk than the time that has passed', async () => {
        const s = setup();
        s.calls.handlePrivateEvent(held(60 * SECOND));
        s.calls.handlePrivateEvent(held(60 * SECOND));
        await settled();
        // The first is taken as it arrives; the second would have needed another minute, so it is refused
        expect(s.hearClip).toHaveBeenCalledTimes(1);
        expect(s.drafts.map(([, d]) => d.state)).toEqual(['lost', 'final']);
    });

    it('hears two short clips one after the other', async () => {
        const s = setup();
        s.calls.handlePrivateEvent(held(SECOND));
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.hearClip).toHaveBeenCalledTimes(2);
        expect(s.drafts.map(([, d]) => d.state)).toEqual(['final', 'final']);
    });

    it('past the longest one stretch of speech may be, offers the words back instead of sending them', async () => {
        const s = setup({ turnSeconds: 1 });
        s.calls.handlePrivateEvent(held(3 * SECOND));
        await settled();
        expect(s.hearClip.mock.calls[0][0].audio).toHaveLength(SECOND);
        expect(s.drafts[0][1]).toMatchObject({ state: 'lost', text: 'open the door', reason: 'cap' });
    });

    it('offers back what arrived when the provider failed, and tells Orbit about a refused key', async () => {
        const s = setup({ answer: { ok: false, provider: true, status: 401, rejected: true, text: 'open the' } });
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.drafts[0][1]).toMatchObject({ state: 'lost', text: 'open the', reason: 'provider' });
        expect(s.settings.report).toHaveBeenCalledWith('ears', 'recognition', { ok: false, status: 401, rejected: true });
    });

    it('books nothing when the worker could not be reached, and says nothing was sent', async () => {
        const s = setup({ answer: { ok: false } });
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.meter.add).not.toHaveBeenCalled();
        expect(s.drafts[0][1]).toMatchObject({ state: 'lost', text: '' });
    });

    it('clears when nothing was said', async () => {
        const s = setup({ answer: { ok: true, text: '' } });
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.drafts[0][1]).toMatchObject({ state: 'cleared', text: '' });
    });
});

describe('the worker call', () => {
    it('posts the clip to /hear with the secret, and reads the words', async () => {
        const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ text: 'hi', ms: 1 }), { status: 200 }));
        const url = workerHearUrl('ws://worker:8830');
        expect(url).toBe('http://worker:8830/hear');
        const answer = await hearAtWorker(url, 'sec', { recognition: { adapter: 'a', model: 'm' }, audio: new Uint8Array([1, 2, 3]) }, fetcher as never);
        expect(answer).toEqual({ ok: true, text: 'hi' });
        expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer sec' });
        expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ recognition: { adapter: 'a', model: 'm' }, audio: 'AQID' });
    });

    it('never throws when the worker is away', async () => {
        const fetcher = vi.fn(async () => {
            throw new Error('down');
        });
        expect(await hearAtWorker('http://x/hear', undefined, { recognition: { adapter: 'a', model: 'm' }, audio: new Uint8Array(1) }, fetcher as never)).toEqual({ ok: false });
    });
});

describe('the bot takes a held line', () => {
    const links: unknown[] = [];
    afterEach(() => links.splice(0));

    const joined = (id: number) => ({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: `room_${id}`, name: `P${id}`, uuid: `uuid-${id}`, tags: [] } } });
    const line = (message: string, spoken?: { botId: string; turnId: string }) => ({
        $case: 'publicEvent',
        publicEvent: { spaceName: SPACE, senderUserId: 'room_7', spaceEvent: { event: { $case: 'spaceMessage', spaceMessage: { name: 'P7', message, ...(spoken ? { spoken } : {}) } } } },
    });

    it('with others in the bubble and no name said, and only that line', async () => {
        const bot = new BotClient({
            botId: 'abc',
            name: 'Echo',
            roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
            pusherUrl: 'http://play.example.test',
            position: { x: 100, y: 100 },
            viewport: { top: 0, bottom: 600, left: 0, right: 800 },
            characterTextureIds: [],
        });
        bot.setFullConfig({ botId: 'abc', voiceEnabled: true } as never);
        const send = vi.fn();
        Object.assign(bot as unknown as { send: unknown }, { send });
        const onChatMessage = vi.fn(async () => undefined);
        const internals = bot as unknown as {
            spaces: Map<string, string>;
            startVoice(): void;
            handleSubMessage(m: unknown): Promise<void>;
            behavior: unknown;
            mayChat: () => Promise<boolean>;
            voice: { settings: VoiceSettings; hearClip: (r: HeldRequest) => Promise<HeldAnswer> };
        };
        internals.spaces.set(SPACE, BOT);
        internals.startVoice();
        internals.behavior = { onSpaceUserJoined: vi.fn(async () => undefined), onChatMessage, getTalker: () => null };
        internals.mayChat = async () => true;
        Object.assign(internals.voice, { settings: settingsOf(), hearClip: async () => ({ ok: true, text: 'open the door' }) });
        await internals.handleSubMessage(joined(7));
        await internals.handleSubMessage(joined(8));

        await internals.handleSubMessage({
            $case: 'privateEvent',
            privateEvent: { spaceName: SPACE, receiverUserId: BOT, sender: { spaceUserId: 'room_7', uuid: 'uuid-7', tags: [], name: 'P7' }, spaceEvent: { event: { $case: 'voiceHeld', voiceHeld: { audio: new Uint8Array(SECOND) } } } },
        });
        await settled();
        const draft = send.mock.calls.map(([m]) => m.message.privateEvent?.spaceEvent.event).find((e) => e?.$case === 'botVoiceDraft');
        expect(draft.botVoiceDraft).toMatchObject({ state: 'final', text: 'open the door' });

        await internals.handleSubMessage(line('something else, typed'));
        expect(onChatMessage).not.toHaveBeenCalled();
        await internals.handleSubMessage(line('open the door', { botId: 'abc', turnId: draft.botVoiceDraft.turnId }));
        expect(onChatMessage).toHaveBeenCalledTimes(1);
    });
});
