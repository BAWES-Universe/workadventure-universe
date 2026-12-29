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

/** The same voice, with the hearing paid by Universe AI and not on the owner's own key. */
const universeHearing = (): SpeakingNow => ({ ...speaking(), providers: { recognition: { providerId: 'ears', owner: false }, speech: { providerId: 'voice', owner: false } } });

function settingsOf(turnSeconds?: number): VoiceSettings {
    return {
        active: vi.fn(async () => speaking(turnSeconds)),
        sessionSettings: vi.fn(async () => ({ recognition: { adapter: 'deepgram', model: 'm', key: 'k' }, speech: { adapter: 'x', model: 't', voiceId: 'v' }, expression: 'natural' as const })),
        report: vi.fn(),
    };
}

/** A clip as the game sends it: by default it says the recording began a little before the clip's own length. `timing`: {} is an older game. */
const held = (bytes: number, sender: { spaceUserId?: string; tags?: string[] } = {}, receiver = BOT, timing: { startAgeMs?: number; clipId?: string } = { startAgeMs: bytes / 16 + 100 }) =>
    ({
        spaceName: SPACE,
        receiverUserId: receiver,
        sender: { spaceUserId: 'room_7', uuid: 'uuid-7', tags: [], name: 'p', ...sender },
        spaceEvent: { event: { $case: 'voiceHeld', voiceHeld: { audio: new Uint8Array(bytes).fill(1), ...timing } } },
    } as unknown as PrivateEventPusherToFront);

const sendHeldTurn = (turnId: string, from = 'room_7') =>
    ({
        spaceName: SPACE,
        receiverUserId: BOT,
        sender: { spaceUserId: from, uuid: `uuid-${from}`, tags: [], name: 'p' },
        spaceEvent: { event: { $case: 'voiceHeld', voiceHeld: { audio: new Uint8Array(), turnId } } },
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
    const taken = vi.fn();
    calls.onHeldTurn = taken;
    const meter = { add: vi.fn() };
    calls.meter = meter as never;
    calls.spaceUserJoined(SPACE, person('room_7'));
    if (options.group) calls.spaceUserJoined(SPACE, person('room_8'));
    return { calls, sent, drafts, signals, statuses, settings, hearClip, meter, taken };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("when a held clip began", () => {
    afterEach(() => vi.restoreAllMocks());

    const at = (now: number) => vi.spyOn(Date, 'now').mockReturnValue(now);
    const heardOf = async (s: ReturnType<typeof setup>) => {
        await settled();
        return s.taken.mock.calls[0][3];
    };

    it('is the earlier of what its arrival says and what the game says, never later', async () => {
        for (const [startAgeMs, startedAt] of [[9_000, 91_000], [500, 98_000]]) {
            at(100_000);
            const s = setup();
            s.calls.handlePrivateEvent(held(2 * SECOND, {}, BOT, { startAgeMs }));
            expect(await heardOf(s)).toMatchObject({ startedAt, latestAt: 98_000 });
        }
    });

    it('does not move later with a slow upload, told by the message that goes ahead of the audio', async () => {
        const s = setup();
        // Let go after two seconds: the small message arrives at once, the audio ten seconds later
        at(100_000);
        s.calls.handlePrivateEvent(held(0, {}, BOT, { startAgeMs: 2_000, clipId: 'c1' }));
        expect(s.hearClip).not.toHaveBeenCalled();
        at(110_000);
        s.calls.handlePrivateEvent(held(2 * SECOND, {}, BOT, { startAgeMs: 2_050, clipId: 'c1' }));
        expect(await heardOf(s)).toMatchObject({ startedAt: 98_000, latestAt: 108_000 });
    });

    it("takes nobody else's message ahead for theirs", async () => {
        const s = setup({ group: true });
        at(100_000);
        s.calls.handlePrivateEvent(held(0, { spaceUserId: 'room_8' }, BOT, { startAgeMs: 60_000, clipId: 'c1' }));
        s.calls.handlePrivateEvent(held(2 * SECOND, {}, BOT, { startAgeMs: 2_000, clipId: 'c1' }));
        expect(await heardOf(s)).toMatchObject({ startedAt: 98_000 });
    });

    it('is not known from an older game, which says nothing of it', async () => {
        const s = setup();
        s.calls.handlePrivateEvent(held(2 * SECOND, {}, BOT, {}));
        const heard = await heardOf(s);
        expect(heard).toMatchObject({ untimed: true });
        expect(heard.startedAt).toBeUndefined();
    });
});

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
        expect(s.drafts).toEqual([['room_7', { turnId: expect.stringMatching(/^held-/), state: 'final', text: 'open the door', onlyYou: true }]]);
        // The bot takes the turn itself: the words never go round as a chat line
        expect(s.taken.mock.calls).toEqual([[SPACE, 'room_7', 'open the door', expect.objectContaining({ startedAt: expect.any(Number), speechReported: false })]]);
        // The hold is the ask: neither the group's keep-listening gate nor the name is needed
        expect(s.calls.hears).not.toHaveBeenCalled();
        expect(s.meter.add).toHaveBeenCalledWith(expect.objectContaining({ part: 'hearing', ms: 2000, owner: true }));
        expect(s.settings.report).toHaveBeenCalledWith('ears', 'recognition', { ok: true });
        // And it is used up: a chat line or a "Send" that names it again is not a second request
        const turnId = s.drafts[0][1].turnId;
        expect(s.calls.acceptSpoken(SPACE, 'room_7', turnId, 'open the door')).toBe('duplicate');
        s.calls.handlePrivateEvent(sendHeldTurn(turnId));
        await settled();
        expect(s.taken).toHaveBeenCalledTimes(1);
        expect(s.drafts).toHaveLength(1);
    });

    it('is not taken by the bot when the words did not all come through, until that person sends them, and then once', async () => {
        const s = setup({ turnSeconds: 1, group: true });
        s.calls.handlePrivateEvent(held(3 * SECOND));
        await settled();
        expect(s.taken).not.toHaveBeenCalled();
        const turnId = s.drafts[0][1].turnId;
        // Someone else cannot send it for them
        s.calls.handlePrivateEvent(sendHeldTurn(turnId, 'room_8'));
        await settled();
        expect(s.taken).not.toHaveBeenCalled();
        s.calls.handlePrivateEvent(sendHeldTurn(turnId));
        s.calls.handlePrivateEvent(sendHeldTurn(turnId));
        await settled();
        expect(s.taken.mock.calls).toEqual([[SPACE, 'room_7', 'open the door', expect.objectContaining({ startedAt: expect.any(Number), speechReported: false })]]);
        expect(s.drafts.filter(([to]) => to === 'room_7').map(([, d]) => [d.state, d.text, d.onlyYou])).toEqual([
            ['lost', 'open the door', true],
            ['final', 'open the door', true],
        ]);
        expect(s.hearClip).toHaveBeenCalledTimes(1);
    });

    it('is not heard, and costs nothing, from someone who may not talk with the bot', async () => {
        const s = setup();
        s.calls.mayHold = vi.fn(async () => false);
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.calls.mayHold).toHaveBeenCalledWith(SPACE, 'room_7');
        expect(s.hearClip).not.toHaveBeenCalled();
        expect(s.meter.add).not.toHaveBeenCalled();
        expect(s.drafts.map(([, d]) => [d.state, d.text])).toEqual([['lost', '']]);
    });

    it('is not heard on Universe AI from someone whose replies are used up: nothing is paid and no words are sent', async () => {
        const s = setup();
        vi.mocked(s.settings.active).mockResolvedValue(universeHearing());
        s.calls.atReplyLimit = vi.fn(async () => true);
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.calls.atReplyLimit).toHaveBeenCalledWith(SPACE, 'room_7');
        expect(s.hearClip).not.toHaveBeenCalled();
        expect(s.meter.add).not.toHaveBeenCalled();
        expect(s.taken).not.toHaveBeenCalled();
        expect(s.drafts).toEqual([]);
    });

    it('is heard on Universe AI while they have a reply left, and on the owner\'s own key without asking', async () => {
        const paid = setup();
        vi.mocked(paid.settings.active).mockResolvedValue(universeHearing());
        paid.calls.atReplyLimit = vi.fn(async () => false);
        paid.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(paid.hearClip).toHaveBeenCalledTimes(1);

        const own = setup();
        own.calls.atReplyLimit = vi.fn(async () => true);
        own.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(own.calls.atReplyLimit).not.toHaveBeenCalled();
        expect(own.hearClip).toHaveBeenCalledTimes(1);
    });

    it('is not heard in a meeting room, where the bot never answers', async () => {
        const s = setup();
        s.calls.isMeeting = (space) => space === SPACE;
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.hearClip).not.toHaveBeenCalled();
    });

    it('books the hearing when the worker was given the clip and never answered, without blaming the key', async () => {
        const s = setup({ answer: { ok: false, sent: true } });
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.meter.add).toHaveBeenCalledWith(expect.objectContaining({ part: 'hearing', ms: 1000 }));
        expect(s.settings.report).not.toHaveBeenCalled();
    });

    it('books the hearing when the worker itself failed on the clip, as a voice note is booked', async () => {
        const s = setup({ answer: { ok: false, http: 500 } });
        s.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(s.meter.add).toHaveBeenCalledWith(expect.objectContaining({ part: 'hearing', ms: 1000 }));
        expect(s.settings.report).not.toHaveBeenCalled();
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

    it('tells the bot what came through of words that are only offered back, and nothing of a clip taken whole', async () => {
        const lost = setup({ answer: { ok: false, provider: true, status: 500, text: 'no wait' } });
        const half = vi.fn();
        lost.calls.onHalfHeard = half;
        lost.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(half.mock.calls).toEqual([[SPACE, 'room_7', 'no wait']]);
        const whole = setup();
        whole.calls.onHalfHeard = half;
        whole.calls.handlePrivateEvent(held(SECOND));
        await settled();
        expect(half).toHaveBeenCalledTimes(1);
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

    const failing = (error: unknown) =>
        hearAtWorker('http://x/hear', undefined, { recognition: { adapter: 'a', model: 'm' }, audio: new Uint8Array(1) }, (async () => {
            throw error;
        }) as never);

    it('never throws when the worker is away, and says the clip never got there', async () => {
        expect(await failing(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))).toEqual({ ok: false });
    });

    it.each([
        ['the wait ran out', new DOMException('timed out', 'TimeoutError')],
        ['the connection dropped', Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } })],
    ])('says the clip was sent when %s', async (_name, error) => {
        expect(await failing(error)).toEqual({ ok: false, sent: true });
    });
});

describe('the bot takes a held turn', () => {
    const joined = (id: number) => ({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: `room_${id}`, name: `P${id}`, uuid: `uuid-${id}`, tags: [] } } });
    const hold = (turnId?: string) => ({
        $case: 'privateEvent',
        privateEvent: {
            spaceName: SPACE,
            receiverUserId: BOT,
            sender: { spaceUserId: 'room_7', uuid: 'uuid-7', tags: [], name: 'P7' },
            spaceEvent: { event: { $case: 'voiceHeld', voiceHeld: turnId ? { audio: new Uint8Array(), turnId } : { audio: new Uint8Array(SECOND) } } },
        },
    });

    async function bot(gate?: { check: ReturnType<typeof vi.fn> }, person: { isPersonKnown?: () => boolean; replyLimitFor?: (playerId: number) => Promise<unknown> } = {}) {
        const client = new BotClient({
            botId: 'abc',
            name: 'Echo',
            roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
            pusherUrl: 'http://play.example.test',
            position: { x: 100, y: 100 },
            viewport: { top: 0, bottom: 600, left: 0, right: 800 },
            characterTextureIds: [],
        });
        client.setFullConfig({ botId: 'abc', voiceEnabled: true } as never);
        const send = vi.fn();
        Object.assign(client as unknown as { send: unknown }, { send });
        const onChatMessage = vi.fn(async (..._args: unknown[]) => undefined);
        const hearClip = vi.fn(async () => ({ ok: true, text: 'open the door' }));
        const internals = client as unknown as {
            spaces: Map<string, string>;
            startVoice(): void;
            handleSubMessage(m: unknown): Promise<void>;
            behavior: unknown;
            accessGate: unknown;
            voice: { settings: VoiceSettings; hearClip: unknown };
        };
        internals.spaces.set(SPACE, BOT);
        internals.startVoice();
        internals.behavior = { onSpaceUserJoined: vi.fn(async () => undefined), onChatMessage, getTalker: () => null, isPersonKnown: person.isPersonKnown ?? (() => true), getPersonForAccess: () => ({}), replyLimitFor: person.replyLimitFor };
        internals.accessGate = gate;
        const settings = settingsOf();
        if (person.replyLimitFor) vi.mocked(settings.active).mockResolvedValue(universeHearing());
        Object.assign(internals.voice, { settings, hearClip });
        await internals.handleSubMessage(joined(7));
        await internals.handleSubMessage(joined(8));
        const events = () => send.mock.calls.map(([m]) => m.message);
        const drafts = () => events().flatMap((m) => (m.privateEvent?.spaceEvent.event.$case === 'botVoiceDraft' ? [m.privateEvent] : []));
        return { internals, onChatMessage, hearClip, events, drafts };
    }

    it('itself, for that person alone, with nothing sent to the bubble', async () => {
        const t = await bot();
        await t.internals.handleSubMessage(hold());
        await settled();
        expect(t.drafts()).toHaveLength(1);
        expect(t.drafts()[0].receiverUserId).toBe('room_7');
        expect(t.drafts()[0].spaceEvent.event.botVoiceDraft).toMatchObject({ state: 'final', text: 'open the door', onlyYou: true });
        expect(t.onChatMessage).toHaveBeenCalledTimes(1);
        const call = t.onChatMessage.mock.calls[0];
        expect([call[0], call[1], call[2], call[9]]).toEqual([SPACE, 'open the door', 7, true]);
        // No public event carries the words
        expect(t.events().filter((m) => m.publicEvent)).toEqual([]);
    });

    it('from someone who has only just arrived, once the game has said who they are', async () => {
        const gate = { check: vi.fn(async () => ({ allowed: true, kind: 'allowed' })) };
        let asked = 0;
        const t = await bot(gate, { isPersonKnown: () => ++asked > 2 });
        await t.internals.handleSubMessage(hold());
        expect(gate.check).not.toHaveBeenCalled();
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(asked).toBe(3);
        expect(gate.check).toHaveBeenCalledTimes(1);
        expect(t.onChatMessage).toHaveBeenCalledTimes(1);
    });

    it('not from someone whose replies are used up: nothing is heard, and only they are shown the limit card', async () => {
        const replyLimitFor = vi.fn(async () => ({ limit: 'person', resetsAt: '2026-12-29T20:00:00Z', who: 'member' }));
        const t = await bot(undefined, { replyLimitFor });
        await t.internals.handleSubMessage(hold());
        await settled();
        expect(replyLimitFor).toHaveBeenCalledWith(7);
        expect(t.hearClip).not.toHaveBeenCalled();
        expect(t.onChatMessage).not.toHaveBeenCalled();
        const cards = t.events().flatMap((m) => (m.privateEvent?.spaceEvent.event.$case === 'botReplyLimit' ? [m.privateEvent] : []));
        expect(cards.map((c) => [c.receiverUserId, c.spaceEvent.event.botReplyLimit.limit])).toEqual([['room_7', 'person']]);
        expect(t.events().filter((m) => m.publicEvent)).toEqual([]);
    });

    it('not from someone who may not chat with it: nothing is heard, and only they are told', async () => {
        const gate = { check: vi.fn(async () => ({ allowed: false, kind: 'refused', line: 'Members only.' })) };
        const t = await bot(gate);
        await t.internals.handleSubMessage(hold());
        await settled();
        expect(t.hearClip).not.toHaveBeenCalled();
        expect(t.onChatMessage).not.toHaveBeenCalled();
        const lines = t.events().flatMap((m) => (m.publicEvent?.spaceEvent.event.$case === 'spaceMessage' ? [m.publicEvent.spaceEvent.event.spaceMessage] : []));
        expect(lines.map((line) => [line.message, line.onlyFor])).toEqual([['Members only.', 'room_7']]);
    });
});
