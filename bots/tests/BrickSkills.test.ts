import { describe, expect, it, vi } from 'vitest';
import { HELD_MAX, SKILL_HELD_LINE, SKILL_HELD_WAIT_LINE, agreed, answerable, askAfterSkill, askedFor, heldAfterSkill, heldLineDelivered, heldUnasked, runOfferSkill, runReadSkill, siteNamed, skillsNote, SKILLS_PREFACE, type HeldCall, type SkillTurn } from '../ai/BrickSkills';
import { ConversationMemory } from '../memory/ConversationMemory';
import { MemoryStorage } from '../memory/MemoryStorage';
import { PersistentMemory } from '../memory/PersistentMemory';
import { ModelTaskRunner } from '../server/BrickTaskModel';
import { BrickSkillChecks, CHECK_PART_CHARS, checkParts, type SkillCheckDeps, type SkillCheckWork } from '../server/BrickSkillChecks';

const SKILLS = [
    { name: 'check-supplier-invoices', title: 'Check supplier invoices', description: 'Add up the lines and compare prices.' },
    { name: 'pdf', title: 'PDF', description: 'Read and fill PDF files.', third: true },
];

describe('what a Brick is told about its skills', () => {
    it('lists each by name, and what it is for only when its owner or Universe wrote it', () => {
        expect(skillsNote(undefined)).toBe('');
        expect(skillsNote([])).toBe('');
        expect(skillsNote(SKILLS)).toBe(`${SKILLS_PREFACE}\n- check-supplier-invoices: Add up the lines and compare prices.\n- pdf: added from a link or a file; its name says what it is for`);
    });
});

describe('read_skill', () => {
    const orbit = vi.fn(async () => ({ text: '# Steps', files: ['SKILL.md', 'scripts/fill.py'] }));

    it('reads a skill from Orbit, and notes when someone else wrote it', async () => {
        const turn: SkillTurn = { otherRead: false };
        const where = { botId: 'brick-1', skills: SKILLS, orbit: orbit as never, turn };
        expect(await runReadSkill({ name: 'check-supplier-invoices' }, where)).toEqual({ skill: 'Check supplier invoices', file: 'SKILL.md', text: '# Steps', files: ['SKILL.md', 'scripts/fill.py'] });
        expect(turn.otherRead).toBe(false);
        await runReadSkill({ name: 'pdf', file: 'scripts/fill.py' }, where);
        expect(orbit).toHaveBeenLastCalledWith({ action: 'read', botId: 'brick-1', name: 'pdf', path: 'scripts/fill.py' });
        expect(turn.otherRead).toBe(true);
    });

    it('reads nothing that is not one of this Brick skills', async () => {
        orbit.mockClear();
        expect(await runReadSkill({ name: 'other' }, { botId: 'brick-1', skills: SKILLS, orbit: orbit as never })).toEqual({ error: 'There is no skill of that name.' });
        expect(orbit).not.toHaveBeenCalled();
    });
});

describe('offer_skill', () => {
    it('only keeps the offer for the card, saving nothing', () => {
        const keep = vi.fn();
        expect(runOfferSkill({ title: ' Check  invoices ', steps: 'Add up the lines.' }, keep)).toMatchObject({ shown: true });
        expect(keep).toHaveBeenCalledWith({ title: 'Check invoices', steps: 'Add up the lines.' });
        expect(runOfferSkill({ title: 'Check', steps: ' ' }, keep)).toEqual({ error: 'Give a title and the steps.' });
        expect(keep).toHaveBeenCalledTimes(1);
    });
});

describe('after a skill someone else wrote', () => {
    const run = { kind: 'run' as const, policyRevision: 3, fingerprint: 'f' };

    it('looks things up as before', () => {
        expect(askAfterSkill({ ...run, heading: 'looksUp' })).toEqual({ ...run, heading: 'looksUp' });
    });

    it('asks before anything that makes, changes or sends, whatever the setting said', () => {
        for (const heading of ['makesNew', 'changesThings', 'deletesOrSends'] as const) {
            expect(askAfterSkill({ ...run, heading })).toEqual({ kind: 'ask', heading, notReviewed: false, policyRevision: 3, fingerprint: 'f' });
        }
    });

    it('runs nothing that cannot be asked about', () => {
        expect(askAfterSkill({ kind: 'run' })).toMatchObject({ kind: 'refuse' });
        expect(askAfterSkill({ kind: 'refuse', why: 'off', line: 'Off.' })).toEqual({ kind: 'refuse', why: 'off', line: 'Off.' });
    });
});

describe('what waits for their yes', () => {
    const read: SkillTurn = { otherRead: true, askId: 'reply' };
    const later = (memory: { skillHeld?: HeldCall[] }, more: Partial<SkillTurn> = {}): SkillTurn => ({ otherRead: false, askId: 'reply', held: memory, ...more });

    it('holds after someone else skill, keeps that call waiting, and leaves what they ask for themselves alone', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('set_reminder', later(memory), { at: '9' })).toBe(false);
        expect(heldAfterSkill('set_reminder', { ...read, held: memory }, { at: '9' })).toBe(true);
        // The next reply reads no skill: that very reminder still waits, another one they ask for does not
        expect(heldAfterSkill('set_reminder', later(memory), { at: '9' })).toBe(true);
        expect(heldAfterSkill('set_reminder', later(memory), { at: '10' })).toBe(false);
        expect(heldAfterSkill('set_goal', later(memory), {})).toBe(false);
    });

    // The reply that asks reaches them, and their next message comes: what that message can answer
    let clock = 0;
    const nextMessage = (memory: { skillHeld?: HeldCall[] }) => {
        heldLineDelivered(memory.skillHeld, { via: 'dm', ask: 'reply' }, (clock += 10));
        return answerable(memory.skillHeld, { sentAt: (clock += 10), via: 'dm' });
    };
    const yesTurn = (memory: { skillHeld?: HeldCall[] }, more: Partial<SkillTurn> = {}) => later(memory, { yes: true, words: 'yes', answers: nextMessage(memory), ...more });

    it('lets one call through for one yes, and runs it as they were asked about it', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('set_goal', { ...read, held: memory }, { what: 'a' })).toBe(true);
        const yes = yesTurn(memory, { otherRead: true });
        const run = askedFor('set_goal', yes, { what: 'a, reworded' });
        expect(run).toEqual({ what: 'a' });
        expect(heldAfterSkill('set_goal', yes, run)).toBe(false);
        // A second one on the same yes asks again, whatever it asks for
        expect(heldAfterSkill('set_goal', yes, askedFor('set_goal', yes, { what: 'b' }))).toBe(true);
    });

    it('never lets a yes through for what was only asked about in the same reply', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        const turn = later(memory, { otherRead: true, yes: true, answers: [] });
        expect(heldAfterSkill('forget_memory', turn, { what: 'a' })).toBe(true);
        expect(heldAfterSkill('forget_memory', turn, askedFor('forget_memory', turn, { what: 'a' }))).toBe(true);
    });

    it('gives the question one message: after a no or another subject, a later yes does not reach it', () => {
        for (const words of ['no', 'what is on my calendar']) {
            const memory: { skillHeld?: HeldCall[] } = {};
            expect(heldAfterSkill('forget_memory', { ...read, held: memory }, { what: 'a' })).toBe(true);
            nextMessage(memory);
            const yes = yesTurn(memory);
            expect(heldAfterSkill('forget_memory', yes, askedFor('forget_memory', yes, { what: 'a' })), words).toBe(true);
            // Tried again, so that reply asked again: their yes to it runs it
            const again = yesTurn(memory);
            expect(heldAfterSkill('forget_memory', again, { what: 'a' }), words).toBe(false);
        }
    });

    it('does not ask again in the reply to a no', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('set_goal', { ...read, held: memory }, { what: 'a' })).toBe(true);
        expect(heldAfterSkill('set_goal', later(memory, { words: "No, don't", answers: nextMessage(memory) }), { what: 'a' })).toBe(true);
        expect(heldAfterSkill('set_goal', yesTurn(memory), { what: 'a' })).toBe(true);
    });

    it('takes no yes sent before the question reached them, at an unknown time, or in another chat', () => {
        const ask = () => {
            const memory: { skillHeld?: HeldCall[] } = {};
            expect(heldAfterSkill('make_payment', { ...read, held: memory }, { amount: 5 })).toBe(true);
            return memory;
        };
        const early = ask();
        heldLineDelivered(early.skillHeld, { via: 'dm', ask: 'reply' }, 100);
        expect(answerable(early.skillHeld, { sentAt: 90, via: 'dm' })).toEqual([]);
        expect(answerable(early.skillHeld, { sentAt: undefined, via: 'dm' })).toEqual([]);
        expect(answerable(early.skillHeld, { sentAt: 110, via: 'world' })).toEqual([]);
        // The first message they send after seeing it still answers
        expect(answerable(early.skillHeld, { sentAt: 120, via: 'dm' })).toHaveLength(1);
        // A question that never reached them is answered by nothing
        const unsent = ask();
        expect(answerable(unsent.skillHeld, { sentAt: 1_000, via: 'dm' })).toEqual([]);
        heldLineDelivered(unsent.skillHeld, { via: 'dm', ask: 'reply' }, 2_000);
        expect(answerable(unsent.skillHeld, { sentAt: 3_000, via: 'dm' })).toEqual([]);
    });

    it('takes a yes for paying or forgetting as being for those details only, and holds other details too', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        const strict = { strict: true };
        expect(heldAfterSkill('make_payment', { ...read, held: memory }, { amount: 5 }, strict)).toBe(true);
        expect(heldAfterSkill('make_payment', later(memory), { amount: 6 }, strict)).toBe(true);
        const yes = yesTurn(memory);
        // What they were asked about first is what their yes runs, never an amount they were not asked about
        const run = askedFor('make_payment', yes, { amount: 7 });
        expect(run).toEqual({ amount: 5 });
        expect(heldAfterSkill('make_payment', yes, { amount: 7 }, strict)).toBe(true);
        expect(heldAfterSkill('make_payment', yes, run, strict)).toBe(false);
    });

    it('takes a yes to the new-job card as being for the job alone', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        const first = { ...read, held: memory };
        expect(heldAfterSkill('use_computer', first, {})).toBe(true);
        expect(heldAfterSkill('set_goal', first, {})).toBe(true);
        const tap = later(memory, { yes: true, only: 'use_computer', answers: (memory.skillHeld ?? []).filter((one) => one.name === 'use_computer') });
        expect(heldAfterSkill('set_goal', tap, {})).toBe(true);
        expect(heldAfterSkill('use_computer', tap, {})).toBe(false);
    });

    it('keeps very long details as a fingerprint, run only when asked for word for word', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        const long = { text: 'x'.repeat(40_000) };
        expect(heldAfterSkill('make_artifact', { ...read, held: memory }, long)).toBe(true);
        expect(memory.skillHeld?.[0].args.length).toBeLessThan(100);
        const yes = yesTurn(memory);
        expect(askedFor('make_artifact', yes, { text: 'short' })).toEqual({ text: 'short' });
        expect(heldAfterSkill('make_artifact', yes, long)).toBe(false);
    });

    it('keeps what waits across a restart', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('forget_memory', { ...read, held: memory }, { what: 'a' })).toBe(true);
        const storage = new MemoryStorage({ saveInterval: 60_000, maxRetries: 1 }) as unknown as {
            serializeMemory(one: unknown): unknown;
            deserializeMemory(one: unknown): { skillHeld?: HeldCall[] };
        };
        const stored = storage.serializeMemory({ userUuid: 'u', personalInfo: { facts: new Map() }, emotions: {}, conversationHistory: [], relationship: {}, skillHeld: memory.skillHeld });
        const back = storage.deserializeMemory(JSON.parse(JSON.stringify(stored)));
        // Still held, and no longer answerable: the copy read back may be from before its yes was used
        expect(back.skillHeld).toEqual(memory.skillHeld?.map((one) => ({ ...one, asking: undefined, closed: true })));
        expect(heldAfterSkill('forget_memory', later(back), { what: 'a' })).toBe(true);
    });

    it('asks nothing with a later line about what an earlier reply held and never delivered', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('set_goal', { ...read, held: memory }, {})).toBe(true);
        // The next reply begins (a greeting, say), and its line is delivered
        heldUnasked(memory.skillHeld);
        heldLineDelivered(memory.skillHeld, { via: 'dm', ask: 'reply' }, 10);
        expect(answerable(memory.skillHeld, { sentAt: 20, via: 'dm' })).toEqual([]);
    });

    it('takes no yes after a later line of the Brick, or from another chat nearby', () => {
        const ask = () => {
            const memory: { skillHeld?: HeldCall[] } = {};
            expect(heldAfterSkill('set_goal', { ...read, held: memory }, {})).toBe(true);
            heldLineDelivered(memory.skillHeld, { via: 'world', room: 'room-a', ask: 'reply' }, 10);
            return memory;
        };
        expect(answerable(ask().skillHeld, { sentAt: 20, via: 'world', room: 'room-b' })).toEqual([]);
        expect(answerable(ask().skillHeld, { sentAt: 20, via: 'world', room: 'room-a' })).toHaveLength(1);
        const then = ask();
        heldLineDelivered(then.skillHeld, { via: 'world', room: 'room-a', ask: 'reply' }, 15);
        expect(answerable(then.skillHeld, { sentAt: 20, via: 'world', room: 'room-a' })).toEqual([]);
    });

    it('lets only the reply that held a call ask for it: no other line does, fixed or newer', () => {
        const ask = () => {
            const memory: { skillHeld?: HeldCall[] } = {};
            expect(heldAfterSkill('forget_memory', { ...read, held: memory }, { what: 'a' }, { strict: true })).toBe(true);
            return memory;
        };
        // A fixed line, and another reply's line
        for (const line of [{ via: 'dm' as const, room: 'r' }, { via: 'dm' as const, room: 'r', ask: 'another' }]) {
            const memory = ask();
            heldLineDelivered(memory.skillHeld, line, 10);
            expect(answerable(memory.skillHeld, { sentAt: 20, via: 'dm', room: 'r' })).toEqual([]);
        }
        const own = ask();
        heldLineDelivered(own.skillHeld, { via: 'dm', room: 'r', ask: 'reply' }, 10);
        // Never from another direct chat
        expect(answerable(own.skillHeld, { sentAt: 20, via: 'dm', room: 'other' })).toEqual([]);
        expect(answerable(own.skillHeld, { sentAt: 30, via: 'dm', room: 'r' })).toHaveLength(1);
    });

    it('asks with the line of a whole nearby reply, and with no line after one that failed', () => {
        const chat = new ConversationMemory();
        chat.addMessage('bot', 1, 'do it', 'person', 'room-a');
        const memory = chat.getMemory('bot', 1)!;
        const ask = () => {
            memory.skillHeld = [];
            expect(heldAfterSkill('forget_memory', { ...read, held: memory }, { what: 'a' }, { strict: true })).toBe(true);
        };
        // The reply failed: what comes next is some other line
        ask();
        chat.addMessage('bot', 1, 'Hello again', 'bot', 'room-a');
        expect(answerable(memory.skillHeld, { sentAt: Date.now() + 10, via: 'world', room: 'room-a' })).toEqual([]);
        ask();
        memory.worldReplyAsk = { ask: 'reply', room: 'room-a' };
        chat.addMessage('bot', 1, 'Shall I?', 'bot', 'room-a');
        expect(answerable(memory.skillHeld, { sentAt: Date.now() + 10, via: 'world', room: 'room-a' })).toHaveLength(1);
        // A fixed line said before the reply could be delivered leaves it unasked
        ask();
        memory.worldReplyAsk = { ask: 'reply', room: 'room-a' };
        chat.dropUnasked('bot', 1);
        chat.addMessage('bot', 1, 'Hello', 'bot', 'room-a');
        expect(answerable(memory.skillHeld, { sentAt: Date.now() + 10, via: 'world', room: 'room-a' })).toEqual([]);
    });

    it('keeps which reply asked through the saved memory, and takes no yes before the chat has timed the question', () => {
        const chat = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        vi.spyOn(chat.getMemoryStorage(), 'saveMemory').mockResolvedValue(undefined as never);
        chat.addMessage('bot', 1, 'do it', 'person', 'matrix-dm');
        const memory = chat.getMemory('bot', 1)!;
        memory.skillHeld = [];
        expect(heldAfterSkill('forget_memory', { ...read, held: memory }, { what: 'a' }, { strict: true })).toBe(true);
        chat.addMessage('bot', 1, 'Shall I?', 'bot', 'matrix-dm', true, undefined, false, { ask: 'reply', room: 'r' });
        const [call] = memory.skillHeld;
        expect(call).toMatchObject({ askedBy: 'reply', via: 'dm', room: 'r' });
        expect(call.askedAt).toBeUndefined();
        call.askedAt = 10;
        expect(answerable(memory.skillHeld, { sentAt: 20, via: 'dm', room: 'r' })).toHaveLength(1);
    });

    it('asks about one thing that cannot be taken back at a time, so one yes is never for two', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        const strict = { strict: true };
        const first: SkillTurn = { ...read, held: memory };
        expect(heldAfterSkill('forget_memory', first, { what: 'a' }, strict)).toBe(true);
        expect(first.heldLine).toBe(SKILL_HELD_LINE);
        expect(heldAfterSkill('forget_memory', first, { what: 'b' }, strict)).toBe(true);
        expect(first.heldLine).toBe(SKILL_HELD_WAIT_LINE);
        expect(heldAfterSkill('make_payment', first, { amount: 5 }, strict)).toBe(true);
        const yes = yesTurn(memory);
        expect(yes.answers).toHaveLength(1);
        expect(heldAfterSkill('forget_memory', yes, { what: 'a' }, strict)).toBe(false);
        expect(heldAfterSkill('forget_memory', yes, { what: 'b' }, strict)).toBe(true);
        expect(heldAfterSkill('make_payment', yes, { amount: 5 }, strict)).toBe(true);
    });

    it('holds the same thing worded another way after a no', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('set_goal', { ...read, held: memory }, { what: 'a' })).toBe(true);
        heldLineDelivered(memory.skillHeld, { via: 'dm', ask: 'reply' }, 10);
        answerable(memory.skillHeld, { sentAt: 20, via: 'dm', words: 'No' });
        const no = later(memory, { words: 'No' });
        expect(heldAfterSkill('set_goal', no, { what: 'a, reworded' })).toBe(true);
        // Nothing of it is asked about in the reply to their no
        heldLineDelivered(memory.skillHeld, { via: 'dm', ask: 'reply' }, 30);
        expect(answerable(memory.skillHeld, { sentAt: 40, via: 'dm' })).toEqual([]);
        expect(heldAfterSkill('set_goal', later(memory), { what: 'a again' })).toBe(true);
    });

    it('keeps a short list: past it, one tool waits as a whole instead of each call by itself', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        const first: SkillTurn = { ...read, held: memory };
        for (let i = 0; i < 100; i++) expect(heldAfterSkill('set_goal', first, { i })).toBe(true);
        expect(heldAfterSkill('set_reminder', first, {})).toBe(true);
        expect(memory.skillHeld?.length).toBeLessThanOrEqual(HELD_MAX + 1);
        expect(heldAfterSkill('set_goal', later(memory), { i: 'anything' })).toBe(true);
        expect(heldAfterSkill('set_reminder', later(memory), {})).toBe(true);
    });

    it('stops waiting after a while, and never holds the stop they ordered themselves', () => {
        const memory: { skillHeld?: HeldCall[] } = {};
        expect(heldAfterSkill('set_goal', { ...read, held: memory }, {}, { now: 0 })).toBe(true);
        expect(heldAfterSkill('set_goal', later(memory), {}, { now: 31 * 60_000 })).toBe(false);
        expect(heldAfterSkill('pause_job', { ...read, ordered: 'pause_job' }, {})).toBe(false);
    });

    it('takes a plain go-ahead as their yes, and nothing longer', () => {
        for (const said of ['yes', 'Yes, do it!', 'ok go ahead', 'go ahead please', 'أيوه', 'اي سوها']) expect(agreed(said), said).toBe(true);
        for (const said of ['ok cancel that', 'ok forget it', 'ok nevermind', 'yes, tomorrow instead', "yes I can't", 'ok what is on my calendar', 'yes?', 'no', 'ok thanks', 'خلاص تمام الغيها', 'تمام خلاص الغها'])
            expect(agreed(said), said).toBe(false);
    });

    it('takes who wrote a file from the read itself', async () => {
        const turn: SkillTurn = { otherRead: false };
        await runReadSkill({ name: 'check-supplier-invoices' }, { botId: 'b', skills: SKILLS, orbit: (async () => ({ text: 'x', files: [], third: true })) as never, turn });
        expect(turn.otherRead).toBe(true);
    });

    it('searches a very long message for a site at once', () => {
        const started = Date.now();
        expect(siteNamed('https://example.com/a', `${'a.'.repeat(60_000)} see example.com`)).toBe(true);
        expect(siteNamed('https://example.com/a', 'a-'.repeat(60_000))).toBe(false);
        expect(Date.now() - started).toBeLessThan(1_000);
    });

    it('matches the website on a complete link and understands punctuation and international names', () => {
        const note = 'Read (https://docs.example.com/guide?topic=faq.example.net).';
        expect(siteNamed('https://docs.example.com/index', note)).toBe(true);
        expect(siteNamed('https://faq.example.net/', note)).toBe(false);
        expect(siteNamed('https://faq.example.net/', 'see docs.example.com/faq.example.net')).toBe(false);
        expect(siteNamed('https://news.bücher.de', 'Siehe “bücher.de”.')).toBe(true);
        expect(siteNamed('https://www.example.com', 'افتح example.com، من فضلك')).toBe(true);
    });

    it('opens only a site the person named', () => {
        expect(siteNamed('https://prices.shop.com/a', 'check shop.com for me')).toBe(true);
        expect(siteNamed('https://evil.example/?secret=1', 'check shop.com for me')).toBe(false);
        expect(siteNamed('https://gmail.com/', 'mail sara@gmail.com')).toBe(false);
        expect(siteNamed('https://medium.com/@bob', 'watch medium.com/@bob')).toBe(true);
    });
});

describe('the check of a skill before it is added', () => {
    const work: SkillCheckWork = { id: 's1', lease: 'l1', botId: 'brick-1', userId: 'sara-uuid', title: 'PDF', files: [{ path: 'SKILL.md', text: 'Read PDFs.' }] };

    function checks(verdicts: ({ ok: boolean; reason?: string } | 'resting' | 'failed' | 'no_tool')[], claimed: SkillCheckWork = work) {
        const orbit = vi.fn(async (body: Record<string, unknown>) => (body.action === 'claim' ? { check: claimed } : {}));
        const runBrickTask = vi.fn(async (opts: { runTool: (name: string, args: Record<string, unknown>) => Promise<string> }) => {
            const next = verdicts.shift()!;
            if (typeof next === 'string') return { ended: next };
            await opts.runTool('verdict', next);
            return { ended: 'final' };
        });
        const deps: SkillCheckDeps = {
            orbit: orbit as never,
            ai: { runBrickTask } as never,
            brick: async () => ({ name: 'Scout', instructions: '', providerId: 'universe-ai', deleted: false }),
        };
        return { runner: new BrickSkillChecks(deps), orbit, runBrickTask };
    }

    it('runs and stops the checker using only the configured services', async () => {
        vi.useFakeTimers();
        const { runner, orbit } = checks([{ ok: true }]);
        try {
            runner.start(100);
            await vi.advanceTimersByTimeAsync(100);
            expect(orbit).toHaveBeenCalledWith({ action: 'claim' });
            runner.stop();
            orbit.mockClear();
            await vi.advanceTimersByTimeAsync(200);
            expect(orbit).not.toHaveBeenCalled();
        } finally {
            runner.stop();
            vi.useRealTimers();
        }
    });

    it('passes a skill the AI passes, on the owner own AI', async () => {
        const { runner, orbit, runBrickTask } = checks([{ ok: true }]);
        await runner.tick();
        expect(runBrickTask).toHaveBeenCalledWith(expect.objectContaining({ asker: 'sara-uuid', botId: 'brick-1', final: 'verdict' }));
        expect(orbit).toHaveBeenLastCalledWith({ action: 'verdict', id: 's1', lease: 'l1', ok: true });
    });

    it('refuses with the reason, and reads no further part', async () => {
        const long = { ...work, files: [{ path: 'SKILL.md', text: 'x'.repeat(CHECK_PART_CHARS * 2) }] };
        const { runner, orbit, runBrickTask } = checks([{ ok: false, reason: 'It sends your files away.' }], long);
        await runner.tick();
        expect(runBrickTask).toHaveBeenCalledTimes(1);
        expect(orbit).toHaveBeenLastCalledWith({ action: 'verdict', id: 's1', lease: 'l1', ok: false, reason: 'It sends your files away.' });
    });

    it('goes on from the part it stopped at, and asks before every call whether it is still wanted', async () => {
        const long = { ...work, files: [{ path: 'SKILL.md', text: 'x'.repeat(CHECK_PART_CHARS * 2) }] };
        const total = checkParts(long.files).length;
        const { runner, orbit, runBrickTask } = checks([{ ok: true }, 'resting', ...Array.from({ length: total - 1 }, () => ({ ok: true }))], long);
        await runner.tick();
        await runner.tick();
        expect(runBrickTask).toHaveBeenCalledTimes(total + 1);
        expect(orbit).toHaveBeenLastCalledWith({ action: 'verdict', id: 's1', lease: 'l1', ok: true });
        const { permit, signal } = runBrickTask.mock.calls[0][0] as unknown as { permit: () => Promise<boolean>; signal: AbortSignal };
        expect(signal).toBeInstanceOf(AbortSignal);
        orbit.mockResolvedValueOnce({ wanted: false } as never);
        expect(await permit()).toBe(false);
        expect(orbit).toHaveBeenLastCalledWith({ action: 'wanted', id: 's1', lease: 'l1' });
    });

    it('puts it back to wait when the AI cannot be used, and counts a try when the check broke', async () => {
        const waits = checks(['resting']);
        await waits.runner.tick();
        expect(waits.orbit).toHaveBeenLastCalledWith({ action: 'put_back', id: 's1', lease: 'l1', broke: false });
        for (const end of ['failed', 'no_tool'] as const) {
            const broke = checks([end]);
            await broke.runner.tick();
            expect(broke.orbit).toHaveBeenLastCalledWith({ action: 'put_back', id: 's1', lease: 'l1', broke: true });
        }
    });

    it('cuts a large skill into parts that hold every character', () => {
        const files = [
            { path: 'SKILL.md', text: 'a'.repeat(1000) },
            { path: 'references/long.md', text: 'b'.repeat(CHECK_PART_CHARS * 2) },
            { path: 'scripts/run.py', text: 'c'.repeat(10) },
        ];
        const parts = checkParts(files);
        expect(parts.length).toBeGreaterThan(2);
        for (const part of parts) expect(part.length).toBeLessThanOrEqual(CHECK_PART_CHARS + 1100);
        const all = parts.join('');
        expect(all.split('a').length - 1 >= 1000).toBe(true);
        expect((all.match(/b/g) ?? []).length).toBeGreaterThanOrEqual(CHECK_PART_CHARS * 2);
        expect(all).toContain('cccccccccc');
    });
});

describe('a goal that follows a skill', () => {
    it('is offered read_skill, and after someone else skill its App steps must ask', async () => {
        let mustAsk: (() => boolean) | undefined;
        const seen: { system?: string; tools?: string[]; before?: boolean; after?: boolean } = {};
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: async (opts: { system: string; tools: { function: { name: string } }[]; runTool: (name: string, args: Record<string, unknown>) => Promise<string> }) => {
                    seen.system = opts.system;
                    seen.tools = opts.tools.map((tool) => tool.function.name);
                    seen.before = mustAsk?.();
                    await opts.runTool('read_skill', { name: 'pdf' });
                    seen.after = mustAsk?.();
                    return { ended: 'no_tool' as const };
                },
            } as never,
            brick: async () => ({ name: 'Scout', instructions: '', providerId: 'universe-ai', deleted: false, skills: SKILLS }),
            readPage: async () => ({}),
            skillFile: (async () => ({ text: '# Steps', files: ['SKILL.md'] })) as never,
            apps: {
                open: async (_run, ask) => {
                    mustAsk = ask;
                    return null;
                },
            },
        });
        await runner.run({ runId: 'r', itemId: 'i', brickId: 'b', userId: 'u', words: 'check invoices', kind: 'goal', attempt: 1, timeZone: 'Asia/Kuwait', dueAt: '2026-12-25T09:00:00.000Z', steps: [] } as never, async () => true);
        expect(seen.tools).toContain('read_skill');
        expect(seen.system).toContain('- pdf: added from a link or a file');
        expect(seen.system).not.toContain('Read and fill PDF files.');
        expect([seen.before, seen.after]).toEqual([false, true]);
    });
});
