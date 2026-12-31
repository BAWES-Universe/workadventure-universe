/**
 * Doing things when asked on a linked device (device AI plan of 29 Dec 2026, part 3): the eleven rules, one `describe` each.
 * The turn, the spoken line code and the approvals are the real ones. Orbit, the hearing, the model, the Apps and the speech
 * are stand-ins: nothing here costs money or sends anything.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS, DeviceTurns, followingYes, type DeviceActing, type DeviceTurnsLimits, type DeviceTurnsPorts, type RedeemedTurn, type TurnView } from '../devices/DeviceTurns';
import { SpokenVoice, type SpeakInput, type SpokenVoicePorts } from '../devices/SpokenVoice';
import { FakeOrbit } from '../mcp/__tests__/FakeOrbit';
import { ToolApprovals, type Outcome, type ProposeInput } from '../mcp/ToolApprovals';
import type { GateDecision } from '../mcp/ToolGate';
import type { ToolServerEntry } from '../mcp/MCPConnector';
import { rememberingAsks, sayingCallReplies } from '../server/CallReplies';
import type { DmReply, DmReplyHooks } from '../server/DmReplyService';
import type { SpeechEvidence } from '../voice/protocol';
import type { SpokenTurn } from '../voice/NoteTurns';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

const BOT = 'bot-1';
const OTHER_BOT = 'bot-2';
const CHAT = '@sara:matrix.test';
const ROOM = '!sara-brick:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: CHAT, isGuest: false };
const SOUND = Buffer.from('OggS-not-real-sound');
const MP3 = Buffer.from('ID3-not-real-mp3');
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Gmail', readyMade: true, title: 'Do it' };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };
const ON_IT = "I'm on it, I'll put it in our chat.";
const SENT = 'I sent it to Ali.';

type Call = { toolName: string; title: string; args: Record<string, unknown> };
const SEND: Call = { toolName: 'GMAIL_SEND_EMAIL', title: 'Send email', args: { to: 'ali@example.com', subject: 'Lunch at one' } };
const PAY: Call = { toolName: 'BANK_CREATE_TRANSFER', title: 'Create transfer', args: { to: 'Ali', amount: 500, currency: 'KWD' } };
const DELETE: Call = { toolName: 'GMAIL_DELETE_MESSAGE', title: 'Delete message', args: { message: 'Lunch at one' } };

const made: DeviceTurns[] = [];
beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
    for (const turns of made.splice(0)) turns.close();
});

function gate<T = void>() {
    let release!: (value: T) => void;
    const promise = new Promise<T>((resolve) => (release = resolve));
    return { promise, release };
}

/** What the stand-in model may use of the world around it. */
interface Around {
    state: { live: boolean | null };
    propose(call: Call, hooks: Partial<DmReplyHooks> & { roomId?: string }, extra?: Partial<ProposeInput>): Promise<string>;
}

/** What the stand-in model does with a line. */
type Model = (words: string, hooks: DmReplyHooks, around: Around) => Promise<DmReply | null>;

/** Asks before the call, as the ordinary reply path does with an App that sends, pays or deletes. */
const askingFor =
    (call: Call): Model =>
    async (words, hooks, w) => {
        if (!/^(send|do it)/i.test(words)) return { text: 'Alright.', media: [] };
        return { text: await w.propose(call, hooks), media: [] };
    };

function world(over: { model?: Model; limits?: Partial<DeviceTurnsLimits>; speak?: (input: SpeakInput) => Promise<Buffer | null> } = {}) {
    const clock = { now: 1_000_000 };
    const orbit = new FakeOrbit();
    const ran = vi.fn(async () => [{ type: 'text', text: 'Done' }]);
    let cards = 0;
    const asks = rememberingAsks({ send: async () => `$card${++cards}`, say: async () => undefined }, () => clock.now);
    // As MatrixDmBridge.sayHowItEnded hands its line to whoever waits for that card
    const followUps = new Map<string, (line: string) => void>();
    const state = { followUpLine: SENT as string | null | ((outcome: Outcome) => string), live: true as boolean | null, speech: 'heard' as SpeechEvidence, words: '', language: undefined as string | undefined };
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: asks.cards,
        nearby: { card: async () => undefined, reply: async () => undefined, say: async () => undefined, write: async () => null },
        gate: { decide: async () => ASK } as never,
        tools: { find: async () => ENTRY, run: ran },
        followUp: async (outcome) => {
            const line = typeof state.followUpLine === 'function' ? state.followUpLine(outcome) : state.followUpLine;
            if (outcome.saidYes && outcome.id && line) followUps.get(outcome.id)?.(line);
        },
        now: () => clock.now,
    });

    const model = vi.fn(async (_botId: string, _person: unknown, words: string, _files: unknown[], hooks: DmReplyHooks) =>
        (over.model ?? (async () => ({ text: 'It is noon.', media: [] })))(words, hooks, self)
    );
    const reply = sayingCallReplies({ callOf: () => undefined, noteCallRoom: () => undefined, hangUpCall: () => undefined }, model as never, asks.since, approvals);

    // As DeviceTurnsWiring and MatrixDmBridge.answerDeviceLine put them together
    const answer = vi.fn<DeviceActing['answer']>(async (roomId, _matrixUserId, line) => {
        const botId = roomId === ROOM ? BOT : OTHER_BOT;
        return (
            (await reply(botId, SARA, line.words, [], {
                roomId,
                eventId: line.eventId,
                outLoud: true,
                inCall: true,
                via: line.via,
                device: { heard: line.heard, live: line.live, expect: line.expect },
                stillOn: line.stillOn,
            } as DmReplyHooks)) ?? undefined
        );
    });
    const acting: DeviceActing = {
        answer,
        followUp: (card) => {
            const line = new Promise<string>((resolve) => followUps.set(card, resolve));
            return followingYes({ line, cancel: () => void followUps.delete(card) }, (tell) => approvals.onYesEnded(card, tell));
        },
        question: (botId, roomId, person) => approvals.spokenQuestion(botId, roomId, person),
        needsTap: (botId, roomId, person) => approvals.spokenQuestionNeedsTap(botId, roomId, person),
        heard: (botId, roomId, person, question) => approvals.questionHeard(botId, roomId, person, question),
        drop: (botId, roomId, person) => approvals.dropSpokenQuestion(botId, roomId, person),
        cardSince: (roomId, at) => asks.since(roomId, at) !== undefined,
    };

    const tickets = new Map<string, RedeemedTurn>();
    const notes = {
        spokenNote: vi.fn(async (): Promise<SpokenTurn> => ({ kind: 'heard', turnId: 'note-1', generation: 1, transcript: state.words, ...(state.language ? { language: state.language } : {}) })),
        answered: vi.fn(async (_turnId: string, _generation: number, _answer: string) => undefined),
        answerFailed: vi.fn(async () => undefined),
        delivered: vi.fn(async () => undefined),
    };
    const chat = {
        mayTalk: vi.fn(async (): Promise<boolean | null> => true),
        roomToSpeakIn: vi.fn(async (botId: string) => ({ ok: true as const, roomId: botId === BOT ? ROOM : '!sara-other:matrix.test' })),
        deliverSpokenReply: vi.fn(async (_bot: string, _room: string, _owner: string, _config: unknown, _reply: { text: string }) => undefined),
        deliverSpokenWords: vi.fn(async () => undefined),
    };
    const talk = vi.fn(async () => ({ text: 'I can only talk here.' }));
    const speak = vi.fn(over.speak ?? (async (_input: SpeakInput): Promise<Buffer | null> => MP3));
    const ports: DeviceTurnsPorts = {
        replySource: async () => 'universe-ai',
        redeem: async (ticket) => {
            const found = tickets.get(ticket) ?? null;
            tickets.delete(ticket);
            return found;
        },
        live: async () => state.live,
        botConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }) as never,
        notes,
        talk,
        chat,
        speak,
        acting,
        voiceIn: async () => state.speech,
        now: () => clock.now,
    };
    const build = () => {
        const turns = new DeviceTurns(ports, { ...DEFAULT_LIMITS, askAgainMs: [], ...over.limits });
        made.push(turns);
        return turns;
    };

    let count = 0;
    const ticketFor = (redeemed: Partial<RedeemedTurn> = {}) => {
        const value = `bdu_${++count}`;
        tickets.set(value, {
            person: { uuid: SARA.uuid, name: SARA.name, matrixUserId: CHAT },
            botId: BOT,
            deviceId: 'd1',
            turnId: `dev:d1:s1:turn${count}`,
            contentHash: createHash('sha256').update(SOUND).digest('hex'),
            seconds: 4,
            defaultVoice: null,
            canAct: true,
            linkNumber: 1,
            ...redeemed,
        });
        return value;
    };

    const self = {
        clock,
        state,
        orbit,
        ran,
        approvals,
        model,
        answer,
        talk,
        speak,
        notes,
        chat,
        build,
        ticketFor,
        turns: undefined as unknown as DeviceTurns,
        /** The App's call, asked about out loud where the line was said. */
        async propose(call: Call, hooks: Partial<DmReplyHooks> & { roomId?: string }, extra: Partial<ProposeInput> = {}): Promise<string> {
            const outcome = (await approvals.propose({
                botId: BOT,
                roomId: hooks.roomId ?? ROOM,
                person: SARA,
                toolName: call.toolName,
                toolTitle: call.title,
                entry: ENTRY,
                args: call.args,
                decision: ASK,
                cardOnly: true,
                spoken: true,
                askAloud: { arabic: false, via: hooks.via },
                ...extra,
            })) as { line?: string };
            return outcome.line ?? 'I put a card in our chat.';
        },
        /** Sends one hold of the button and waits until the turn has ended. */
        async hold(words: string, redeemed: Partial<RedeemedTurn> = {}) {
            state.words = words;
            clock.now += 5_000;
            const ticket = ticketFor(redeemed);
            expect(await self.turns.submit(ticket, async () => SOUND, 1_000)).toEqual({ ok: true });
            const turn = self.turns.find(ticket)!;
            let view: TurnView = turn.view;
            while (view.state !== 'done' && view.state !== 'failed') view = await self.turns.wait(turn, view.rev, 1000);
            await vi.waitFor(() => expect(turn.running).toBe(false));
            return { turn, view, caption: view.answer?.caption ?? '' };
        },
        /** A hold whose answer the board then plays: `whole` as firmware 0.9.22 says it, unset as older boards. */
        async say(words: string, redeemed: Partial<RedeemedTurn> = {}, whole = true) {
            const done = await self.hold(words, redeemed);
            await self.turns.delivered(done.turn, whole);
            return done;
        },
    };
    self.turns = build();
    return self;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('a send asked on the device', () => {
    it('is said back, done once on a spoken yes, and its result is what the Brick says', async () => {
        const w = world({ model: askingFor(SEND) });
        const asked = await w.say('send Ali the lunch mail');
        expect(asked.caption).toContain('ali@example.com');
        expect(asked.view.answer?.needsOk).toBeUndefined();
        expect(w.ran).not.toHaveBeenCalled();

        const yes = await w.say('yes');
        expect(w.ran).toHaveBeenCalledTimes(1);
        expect(yes.caption).toBe(SENT);
        // The yes itself never reaches the model
        expect(w.model).toHaveBeenCalledTimes(1);
    });
});

describe('a computer job in a language the words of paying and deleting cannot be read in', () => {
    it.each([
        ['en', undefined],
        ['ar', undefined],
        ['en-US', undefined],
        ['fr', true],
        ['tr', true],
        // Not said by the hearing: it cannot be told
        [undefined, true],
    ])('a line heard as %s is marked %s, for the reply path to ask with a tap', async (language, tapJobs) => {
        const w = world();
        w.state.language = language;
        await w.hold('find me flights to Cairo');
        expect(w.answer.mock.calls[0][2].heard.tapJobs).toBe(tapJobs);
    });
});

describe('rule 1: a turn answered twice never does the thing twice', () => {
    it('runs the reply once when the board sends the same turn again, keyed by the turn', async () => {
        const w = world();
        const first = await w.hold('remind me at five', { turnId: 'dev:d1:s1:same' });
        const again = await w.hold('remind me at five', { turnId: 'dev:d1:s1:same' });
        expect(w.answer).toHaveBeenCalledTimes(1);
        expect(w.answer.mock.calls[0][2].eventId).toBe('$device-dev:d1:s1:same');
        expect(again.caption).toBe(first.caption);
    });

    it('tells Orbit the turn is used before anything is done, so a restart or a failure after it never runs it again', async () => {
        const order: string[] = [];
        const w = world({
            model: async (_words, hooks) => {
                if (await hooks.stillOn!()) order.push('did it');
                throw new Error('the model went away');
            },
        });
        w.notes.answered.mockImplementation(async (_turnId: string, _generation: number, answer: string) => void order.push(`kept "${answer}"`));
        const turn = await w.hold('remind me at five');
        expect(turn.view.state).toBe('done');
        expect(order).toEqual(['kept ""', 'did it']);
        expect(w.notes.answerFailed).not.toHaveBeenCalled();

        // The server restarted: Orbit answers that the turn is used, and nothing is asked of the model
        w.turns.close();
        w.turns = w.build();
        w.notes.spokenNote.mockResolvedValue({ kind: 'answered', turnId: 'note-1', transcript: '', answer: '' });
        const after = await w.hold('remind me at five');
        expect(after.view).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(w.answer).toHaveBeenCalledTimes(1);
    });

    it('does nothing when Orbit cannot be told the turn is used', async () => {
        const did = vi.fn();
        const w = world({
            model: async (_words, hooks) => {
                if (await hooks.stillOn!()) did();
                return { text: 'Not this time.', media: [] };
            },
        });
        w.notes.answered.mockRejectedValue(new Error('Orbit is down'));
        await w.hold('remind me at five');
        expect(did).not.toHaveBeenCalled();
    });

    it('gives a turn back when it failed with nothing done', async () => {
        const w = world({
            model: async () => {
                throw new Error('the model went away');
            },
        });
        await w.hold('remind me at five');
        expect(w.notes.answerFailed).toHaveBeenCalledTimes(1);
        expect(w.notes.answered).not.toHaveBeenCalled();
    });
});

describe('rule 2: stopped or unlinked before the action starts does nothing; after, it is finished', () => {
    it('asks no model and approves nothing when the link is gone before the reply', async () => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail');
        w.chat.deliverSpokenWords.mockImplementationOnce(async () => void (w.state.live = false));
        const yes = await w.hold('yes');
        expect(yes.view).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('starts nothing when unlinked while the model thinks', async () => {
        const did = vi.fn();
        const w = world({
            model: async (_words, hooks, w) => {
                w.state.live = false;
                if (await hooks.stillOn!()) did();
                return { text: 'Stopped.', media: [] };
            },
        });
        const turn = await w.hold('remind me at five');
        expect(turn.view.state).toBe('failed');
        expect(did).not.toHaveBeenCalled();
        expect(w.speak).not.toHaveBeenCalled();
    });

    it('starts nothing when the person stops the turn', async () => {
        const thinking = gate();
        const did = vi.fn();
        const w = world({
            model: async (_words, hooks) => {
                await thinking.promise;
                if (await hooks.stillOn!()) did();
                return { text: 'Stopped.', media: [] };
            },
        });
        const ticket = w.ticketFor();
        w.state.words = 'remind me at five';
        await w.turns.submit(ticket, async () => SOUND, 1_000);
        await vi.waitFor(() => expect(w.model).toHaveBeenCalled());
        w.turns.stop(w.turns.find(ticket)!);
        thinking.release();
        await settle();
        expect(did).not.toHaveBeenCalled();
    });

    it('lets what has started finish, the rest of the reply included', async () => {
        const did: string[] = [];
        const w = world({
            model: async (_words, hooks, w) => {
                if (await hooks.stillOn!()) did.push('first step');
                w.state.live = false;
                if (await hooks.stillOn!()) did.push('second step');
                return { text: 'Both are done.', media: [] };
            },
        });
        await w.hold('remind me at five and at six');
        expect(did).toEqual(['first step', 'second step']);
        // Nothing is said to a device that is unlinked
        expect(w.speak).not.toHaveBeenCalled();
    });
});

describe('rule 3: a long action does not hold the board', () => {
    it('says it is on it at the turn limit, and the work goes on to the chat', async () => {
        const slow = gate();
        const did = vi.fn();
        const w = world({
            limits: { deadlineMs: 30 },
            model: async (_words, hooks) => {
                if (!(await hooks.stillOn!())) return null;
                await slow.promise;
                did();
                return { text: 'The page is ready.', media: [] };
            },
        });
        const turn = await w.hold('make me a page about falcons');
        expect(turn.view.state).toBe('done');
        expect(turn.caption).toBe(ON_IT);
        expect(w.chat.deliverSpokenReply.mock.calls.map((call) => call[4].text)).toEqual([ON_IT]);
        expect(did).not.toHaveBeenCalled();
        slow.release();
        await settle();
        expect(did).toHaveBeenCalled();
        expect(w.speak).toHaveBeenCalledTimes(1);
    });

    it('says the same when what a yes started has not ended by then', async () => {
        const w = world({ model: askingFor(SEND), limits: { deadlineMs: 100 } });
        await w.say('send Ali the lunch mail');
        const running = gate();
        w.ran.mockImplementation(async () => {
            await running.promise;
            return [{ type: 'text', text: 'Done' }];
        });
        w.state.followUpLine = null;
        const yes = await w.say('yes');
        expect(w.ran).toHaveBeenCalledTimes(1);
        expect(yes.caption).toBe(ON_IT);
        // How it ended is written when it does, though the Brick had no words for it
        running.release();
        await vi.waitFor(() => expect(w.chat.deliverSpokenReply.mock.calls.map((call) => call[4].text)).toEqual([ON_IT, 'Done.']));
    });

    it('never says one result as another: each yes waits for the card it approved', async () => {
        const toBob: Call = { ...SEND, args: { to: 'bob@example.com', subject: 'Tea at four' } };
        const w = world({
            limits: { deadlineMs: 200 },
            model: async (words, hooks, around) => (words.startsWith('send') ? { text: await around.propose(words.includes('Bob') ? toBob : SEND, hooks), media: [] } : { text: 'Alright.', media: [] }),
        });
        const [first, second] = [gate(), gate()];
        w.ran.mockImplementationOnce(async () => (await first.promise, [{ type: 'text', text: 'Ali' }]));
        w.ran.mockImplementationOnce(async () => (await second.promise, [{ type: 'text', text: 'Bob' }]));
        w.state.followUpLine = (outcome) => `Sent to ${outcome.result}.`;

        await w.say('send Ali the lunch mail');
        expect((await w.say('yes')).caption).toBe(ON_IT);
        await w.say('send Bob the tea mail');
        const waiting = w.hold('yes');
        await vi.waitFor(() => expect(w.ran).toHaveBeenCalledTimes(2));
        first.release();
        await settle();
        second.release();
        expect((await waiting).caption).toBe('Sent to Bob.');
    });
});

describe('a yes is always answered with how it ended', () => {
    const yesWith = async (arrange: (w: ReturnType<typeof world>) => void) => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail');
        w.state.followUpLine = null;
        arrange(w);
        const yes = await w.say('yes');
        return { w, yes };
    };
    const posted = (w: ReturnType<typeof world>) => w.chat.deliverSpokenReply.mock.calls.map((call) => call[4].text);

    it.each([
        ['it ran and the Brick said nothing', () => undefined, 'Done.'],
        ['the App said no', (w: ReturnType<typeof world>) => void w.ran.mockResolvedValue({ error: 'No.', outcome: 'failed' } as never), "That didn't work."],
        ['the run could not be claimed', (w: ReturnType<typeof world>) => void vi.spyOn(w.orbit, 'claim').mockResolvedValue({ claimed: false } as never), "I can't tell if that went through."],
        ['the yes started nothing', (w: ReturnType<typeof world>) => void vi.spyOn(w.orbit, 'decide').mockImplementation(async (_bot, id) => ({ outcome: 'changed', action: { ...w.orbit.actions.get(id)!, status: 'closed' } }) as never), "I can't tell if that went through."],
    ])('when %s: says it, and writes it in the chat', async (_why, arrange, line) => {
        const { w, yes } = await yesWith(arrange);
        expect(yes.caption).toBe(line);
        expect(posted(w)).toEqual([line]);
    });
});

describe('a reply that fails after something may have been done', () => {
    const CUT_OFF = 'Guide was cut off while answering, so some of the work may already be done.';
    const started =
        (end: () => DmReply): Model =>
        async (_words, hooks) => {
            await hooks.stillOn!();
            return end();
        };

    it.each([
        ['the reply says it failed', () => ({ text: '', media: [], failed: true }) as DmReply],
        ['the reply is empty', () => ({ text: '', media: [] }) as DmReply],
    ])('never asks them to try again when %s', async (_why, end) => {
        const w = world({ model: started(end) });
        const turn = await w.hold('remind me at five');
        expect(turn.view.state).toBe('done');
        expect(turn.caption).toContain(CUT_OFF);
        expect(w.notes.answerFailed).not.toHaveBeenCalled();
        // The reply path has written its own note: nothing second is written
        expect(w.chat.deliverSpokenReply).not.toHaveBeenCalled();
    });

    it('writes the note itself when the reply path never got to', async () => {
        const w = world({
            model: started(() => {
                throw new Error('the model went away');
            }),
        });
        const turn = await w.hold('remind me at five');
        expect(turn.caption).toContain(CUT_OFF);
        expect(w.chat.deliverSpokenReply.mock.calls[0][4].text).toContain('Check first');
    });

    it('still asks them to try again when nothing was done', async () => {
        const w = world({ model: async () => ({ text: '', media: [], failed: true }) });
        const turn = await w.hold('remind me at five');
        expect(turn.view).toMatchObject({ state: 'failed', reason: 'failed' });
    });
});

describe('rule 4: "yes" with nothing asked is an ordinary line', () => {
    it('goes to the model as said', async () => {
        const w = world();
        const turn = await w.say('yes');
        expect(w.model.mock.calls[0][2]).toBe('yes');
        expect(turn.caption).toBe('It is noon.');
        expect(w.ran).not.toHaveBeenCalled();
    });
});

describe('rule 5: a yes counts only where the question was asked', () => {
    const asked = async () => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail');
        return w;
    };

    it('not on another device', async () => {
        const w = await asked();
        await w.say('yes', { deviceId: 'd2' });
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('not after the same device was linked again', async () => {
        const w = await asked();
        await w.say('yes', { linkNumber: 2 });
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('not after the device moved on to another Brick', async () => {
        const w = await asked();
        await w.say('what is the time', { botId: OTHER_BOT });
        await w.say('yes');
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('not after a restart of this server', async () => {
        const before = await asked();
        const after = world({ model: askingFor(SEND) });
        await after.say('yes');
        expect(before.ran).not.toHaveBeenCalled();
        expect(after.ran).not.toHaveBeenCalled();
    });

    it.each([
        ['in a call', {}],
        ['in the typed chat', { askAloud: undefined, spoken: false }],
    ])('not for a question asked %s', async (_where, extra) => {
        const w = world();
        const line = await w.propose(SEND, {}, extra);
        w.approvals.questionHeard(BOT, ROOM, SARA, line);
        await w.say('yes');
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('not in a call for a question asked on the device', async () => {
        const w = await asked();
        expect(await w.approvals.spokenAnswer(BOT, ROOM, SARA, 'yes', { startedAt: w.clock.now + 2_000 })).toBe('none');
        expect(w.ran).not.toHaveBeenCalled();
        // And it still waits on the device
        await w.say('yes');
        expect(w.ran).toHaveBeenCalledTimes(1);
    });
});

describe('rule 6: a payment, a purchase and a delete for good are never run by a spoken yes', () => {
    it.each([
        ['a payment', PAY, 'Tap to pay.'],
        ['a delete for good', DELETE, 'Tap to delete.'],
    ])('%s: the board is told it needs their tap, and a yes runs nothing', async (_what, call, line) => {
        const w = world({ model: askingFor(call) });
        const asked = await w.say('do it for me');
        expect(asked.view.answer?.needsOk).toBe(true);
        const yes = await w.say('yes');
        expect(yes.caption).toBe(line);
        expect(yes.view.answer?.needsOk).toBe(true);
        await w.say('yes');
        await w.say('yes, go ahead');
        expect(w.ran).not.toHaveBeenCalled();
        expect(w.orbit.actions.get('act_1')!.status).toBe('waiting');
    });
});

describe('a yes the device cannot stand behind', () => {
    it('a board that never says the question played whole: asked once more, then left to a tap', async () => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail', {}, false);
        const first = await w.say('yes', {}, false);
        expect(first.caption).toContain('ali@example.com');
        await w.say('yes', {}, false);
        await w.say('yes', {}, false);
        expect(w.ran).not.toHaveBeenCalled();
        expect(w.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('a clip with no voice in it: asked once more', async () => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail');
        w.state.speech = 'none';
        const first = await w.say('yes');
        expect(first.caption).toContain('ali@example.com');
        expect(w.ran).not.toHaveBeenCalled();
        w.state.speech = 'heard';
        await w.say('yes');
        expect(w.ran).toHaveBeenCalledTimes(1);
    });

    it('a clip nobody could judge: left to a tap', async () => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail');
        w.state.speech = 'unknown';
        const yes = await w.say('yes');
        expect(yes.view.answer?.needsOk).toBe(true);
        w.state.speech = 'heard';
        await w.say('yes');
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('a hold that began before the question had played', async () => {
        const w = world({ model: askingFor(SEND) });
        const asked = await w.hold('send Ali the lunch mail');
        const ticket = w.ticketFor();
        w.state.words = 'yes';
        await w.turns.delivered(asked.turn, true);
        await w.turns.submit(ticket, async () => SOUND, 60_000);
        await settle();
        expect(w.ran).not.toHaveBeenCalled();
    });

    it('a no cancels', async () => {
        const w = world({ model: askingFor(SEND) });
        await w.say('send Ali the lunch mail');
        await w.say('no');
        await w.say('yes');
        expect(w.ran).not.toHaveBeenCalled();
    });
});

describe('rule 7: a link made before the new warning words has talk only', () => {
    it('takes the talk-only path when Orbit does not say the link may act', async () => {
        const w = world({ model: askingFor(SEND) });
        const turn = await w.say('send Ali the lunch mail', { canAct: false });
        expect(w.talk).toHaveBeenCalledTimes(1);
        expect(w.answer).not.toHaveBeenCalled();
        expect(turn.caption).toBe('I can only talk here.');
    });

    it('takes it when Orbit says nothing at all', async () => {
        const w = world();
        await w.say('send Ali the lunch mail', { canAct: undefined, linkNumber: undefined });
        expect(w.answer).not.toHaveBeenCalled();
    });

    it('has the new powers on the link record that says so', async () => {
        const w = world();
        await w.say('remind me at five', { canAct: true, linkNumber: 2 });
        expect(w.answer.mock.calls[0][2].via).toBe('d1:2');
    });
});

describe("rule 8: a Brick that is not the owner's own has no device turn", () => {
    it('reads no sound and runs nothing when Orbit gives no turn for the ticket', async () => {
        const w = world();
        const read = vi.fn(async () => SOUND);
        expect(await w.turns.submit('bdu_not_theirs', read, 1_000)).toEqual({ ok: false, status: 404, reason: 'unknown' });
        expect(read).not.toHaveBeenCalled();
        expect(w.answer).not.toHaveBeenCalled();
        expect(w.talk).not.toHaveBeenCalled();
    });
});

describe('rule 9: a key said aloud is never written or sent on', () => {
    it('is not written in the chat, not given to the model and reaches no App', async () => {
        const w = world({ model: askingFor(SEND) });
        const key = ['sk-', 'proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD'].join('');
        await w.say(`send Ali my key ${key}`);
        expect(w.answer).not.toHaveBeenCalled();
        expect(w.model).not.toHaveBeenCalled();
        expect(w.chat.deliverSpokenWords).not.toHaveBeenCalled();
        expect(JSON.stringify(w.chat.deliverSpokenReply.mock.calls)).not.toContain(key);
    });
});

describe('rule 10: the answer in the chat and the answer said are the same words', () => {
    it('says what the reply path wrote', async () => {
        const w = world();
        const turn = await w.say('what is the time');
        expect(turn.caption).toBe('It is noon.');
        expect(w.speak.mock.calls[0][0].text).toBe('It is noon.');
        // The reply path writes it: nothing second is written here
        expect(w.chat.deliverSpokenReply).not.toHaveBeenCalled();
    });

    it('says a long answer\'s question whole, as it is in the chat', async () => {
        const w = world({
            model: async (_words, hooks, w) => ({ text: `${'Here is a long story about lunch. '.repeat(20)}${await w.propose(SEND, hooks)}`, media: [] }),
        });
        await w.say('send Ali the lunch mail');
        expect(w.speak.mock.calls[0][0].text).toBe(w.approvals.spokenQuestion(BOT, ROOM, SARA));
    });

    it('arms no yes for a question the voice was too short to say', async () => {
        const w = world({
            model: askingFor(SEND),
            speak: async (input) => {
                input.onCut?.();
                return MP3;
            },
        });
        await w.say('send Ali the lunch mail');
        await w.say('yes');
        expect(w.ran).not.toHaveBeenCalled();
    });
});

describe('rule 11: a changed voice is heard in the answer that announces it', () => {
    it('reads the voice when the answer is spoken, after the reply that changed it', async () => {
        const voice = { id: 'old-voice' };
        const spokenWith: string[] = [];
        const ports: SpokenVoicePorts = {
            voice: () => {
                const id = voice.id;
                return {
                    active: async () => ({ providers: { speech: { owner: false, providerId: 'p' } }, replyLimits: { maxChars: 500, maxSeconds: 20 } }),
                    sessionSettings: async () => ({ speech: { adapter: 'a', model: 'm', voiceId: id, key: 'k' }, expression: 'natural' }),
                    report: () => undefined,
                } as never;
            },
            orbit: {} as never,
            allowance: { checkVoiceAllowance: async () => ({ allowed: true }), releaseVoiceReply: async () => undefined } as never,
            books: { claim: async () => 'claim-1', spoken: async () => undefined },
            preview: async (request) => {
                spokenWith.push(request.speech.voiceId);
                return { ok: true as const, wav: Buffer.from('RIFF'), ms: 900 };
            },
            toMp3: async () => MP3,
        };
        const spoken = new SpokenVoice(ports);
        const w = world({
            speak: (input) => spoken.speak(input),
            model: async (words) => {
                if (words === 'sound cheerful') voice.id = 'new-voice';
                return { text: 'Like this?', media: [] };
            },
        });
        await w.say('hello');
        await w.say('sound cheerful');
        expect(spokenWith).toEqual(['old-voice', 'new-voice']);
    });
});
