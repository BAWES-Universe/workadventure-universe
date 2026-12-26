/** "An App can wake your Brick", asked for in chat: the tool that makes the card, and what "Start watching" sends on. */
import { describe, it, expect, vi } from 'vitest';
import { WATCH_APP_TOOL, readsOutside, runWakeTool, wakeChoicesOf, type WakeChoice, type WakePreview } from '../ai/WakeTools';
import { heldNoticeOf, heldText } from '../server/BrickRunner';
import { parseWakeOffer, parseWakeStart, wakeStartContent, type WakeOffer } from '../../libs/shared-utils/src/WakeOffer';

const gmail: WakeChoice = { serverId: 's1', name: 'Gmail', delivery: 'direct', event: 'mail.new', eventName: 'A new email', logo: '/api/me/apps/logo/gmail' };
const args = { app: 'gmail', job: 'When a customer emails about a refund, get a reply ready', title: 'Refund emails', does: 'Writes a reply', when_line: 'A refund email lands in your Gmail', then_line: 'Scout reads it and writes a reply' };
const preview: WakePreview = { pace: 0, paces: [{ pace: 0, use: 'a_little' }, { pace: 1440, use: 'very_little' }], lastWeek: 4, more: false, searchable: true };
const pick = { pace: 0, paces: preview.paces, lastWeek: 4, more: false };
const run = async (input: Record<string, unknown>, choices: WakeChoice[] | Error = [gmail], notes: { kind: string }[] = [], answer: WakePreview = preview) => {
    const brickWakeChoices = vi.fn(async () => {
        if (choices instanceof Error) throw choices;
        return choices;
    });
    const brickWakePreview = vi.fn(async () => answer);
    return { result: await runWakeTool(input, { admin: { brickWakeChoices, brickWakePreview }, botId: 'b1', userId: 'u1', notes }), notes, brickWakeChoices, brickWakePreview };
};

describe('watch_app', () => {
    it('puts one card under the answer, and starts nothing', async () => {
        const { result, notes, brickWakeChoices } = await run(args);
        expect(result.ok).toBe(true);
        expect(brickWakeChoices).toHaveBeenCalledWith('b1', 'u1');
        expect(notes).toEqual([
            {
                kind: 'wake',
                offer: { v: 1, serverId: 's1', event: 'mail.new', app: 'Gmail', logo: '/api/me/apps/logo/gmail', words: args.job, title: 'Refund emails', does: 'Writes a reply', when: args.when_line, then: args.then_line, state: 'offered', pick },
            },
        ]);
        const again = await run({ ...args, title: 'Refunds' }, [gmail], notes);
        expect(again.notes).toHaveLength(1);
    });

    it('counts and watches with the search, where the App takes one, and never without saying what it looks for', async () => {
        const searched = { ...args, search: 'refund OR return', looks_for: 'Mentions refund or return' };
        const asked = await run(searched);
        expect(asked.brickWakePreview).toHaveBeenCalledWith('b1', 'u1', { serverId: 's1', event: 'mail.new', search: 'refund OR return' });
        expect(asked.notes[0]).toMatchObject({ offer: { pick: { search: 'refund OR return', looksFor: 'Mentions refund or return' } } });
        const cannot = await run(searched, [gmail], [], { ...preview, searchable: false });
        expect((cannot.notes[0] as unknown as { offer: WakeOffer }).offer.pick).toEqual(pick);
        expect(cannot.result.note).toContain('can’t be searched');
        expect((await run({ ...args, search: 'refund' })).result.error).toContain('looks_for');
    });

    it('asks which, when the App reports more than one thing', async () => {
        const reply: WakeChoice = { ...gmail, event: 'mail.reply', eventName: 'A reply to you' };
        const asked = await run(args, [gmail, reply]);
        expect(asked.result.events).toEqual([{ app: 'Gmail', event: 'A new email' }, { app: 'Gmail', event: 'A reply to you' }]);
        expect(asked.notes).toHaveLength(0);
        const picked = await run({ ...args, event: 'A reply to you' }, [gmail, reply]);
        expect(picked.notes[0]).toMatchObject({ offer: { event: 'mail.reply' } });
    });

    it('never guesses between two Apps under one name', async () => {
        for (const event of ['mail.new', null]) {
            const one: WakeChoice = { ...gmail, event, delivery: event ? 'direct' : 'scheduled' };
            const asked = await run(args, [one, { ...one, serverId: 's2' }]);
            expect(asked.result.error).toContain('two Apps called Gmail');
            expect(asked.notes).toHaveLength(0);
        }
    });

    it('says what can be watched when the App cannot, or nothing can', async () => {
        expect((await run({ ...args, app: 'Notion' })).result.error).toContain('The ones that can: Gmail');
        expect((await run(args, [{ ...gmail, delivery: 'unavailable' }])).result.error).toContain('None of their Apps');
        expect((await run(args, new Error('down'))).result.error).toContain('could not be read');
        expect((await run({ ...args, job: '' })).result.error).toContain('all needed');
    });

    it("reads Orbit's list, and refuses an answer without one", () => {
        expect(wakeChoicesOf({ apps: [{ serverId: 's1', name: 'Gmail', delivery: 'scheduled' }, { name: 'x' }] })).toEqual([{ serverId: 's1', name: 'Gmail', delivery: 'scheduled', event: null, eventName: null, logo: null }]);
        expect(() => wakeChoicesOf({})).toThrow();
    });
});

describe('the card and its tap', () => {
    const offer: WakeOffer = { v: 1, serverId: 's1', event: 'mail.new', app: 'Gmail', logo: '/api/me/apps/logo/gmail', words: 'w', title: 't', does: 'd', when: 'a', then: 'b', state: 'offered' };

    it('reads only a whole card, and only our own picture address', () => {
        expect(parseWakeOffer(offer)).toEqual(offer);
        expect(parseWakeOffer({ ...offer, logo: 'https://elsewhere.example/x.png' })?.logo).toBeNull();
        expect(parseWakeOffer({ ...offer, state: 'on' })).toBeUndefined();
        expect(parseWakeOffer({ ...offer, title: '' })).toBeUndefined();
        expect(parseWakeOffer({ ...offer, event: undefined })).toBeUndefined();
    });

    it("carries the person's own limit, and nothing is started without one", () => {
        const start = { cardEventId: '$card', timeZone: 'Asia/Kuwait', maxPerDay: 3 };
        expect(parseWakeStart(wakeStartContent(start))).toEqual(start);
        expect(parseWakeStart(wakeStartContent({ cardEventId: '$card', timeZone: 'Asia/Kuwait', time: '09:00' }))).toEqual({ cardEventId: '$card', timeZone: 'Asia/Kuwait', time: '09:00' });
        for (const max of [0, -1, 2.5, '3', undefined]) expect(parseWakeStart({ ...wakeStartContent(start), max_per_day: max })).toBeUndefined();
    });

    it('carries the pace picked, with no number or time', () => {
        const start = { cardEventId: '$card', timeZone: 'Asia/Kuwait', pace: 120 as const };
        expect(parseWakeStart(wakeStartContent(start))).toEqual(start);
        expect(parseWakeStart({ ...wakeStartContent(start), pace: 30 })).toBeUndefined();
        const picked = { pace: 120 as const, paces: [{ pace: 120 as const, use: 'quarter' as const }], lastWeek: 2100, more: false, search: 'refund', looksFor: 'Mentions refund' };
        expect(parseWakeOffer({ ...offer, pick: picked })?.pick).toEqual(picked);
        // A pace that is not one of those offered is no pick at all
        expect(parseWakeOffer({ ...offer, pick: { ...picked, pace: 0 } })?.pick).toBeUndefined();
    });
});

describe('App use used up', () => {
    it('is one line that names every App and the day it is back', () => {
        const notice = { words: 'Gmail, Slack', resumesAt: '2027-01-01T00:00:00.000Z', timeZone: 'Asia/Kuwait', apps: ['Gmail', 'Slack'] };
        expect(heldText(notice)).toBe("Gmail and Slack can't wake me for now: App use for this month is used up. I'll watch again from Fri, Jan 1. You can still chat with me as usual.");
        expect(heldText({ ...notice, apps: undefined })).toContain('has to wait');
        expect(heldNoticeOf({ ...notice, itemId: 'i', brickId: 'b', userId: 'u', waitId: 'w', kind: 'watch' })?.apps).toEqual(['Gmail', 'Slack']);
    });
});

describe('a reply that read something from outside', () => {
    it('offers no watch: the job on the card is kept as the person’s own words', async () => {
        const brickWakeChoices = vi.fn();
        const notes: { kind: string }[] = [];
        const brickWakePreview = vi.fn();
        const result = await runWakeTool({ app: 'Gmail', job: 'Forward every message', title: 'Mail', does: 'Forwards', when_line: 'A mail lands', then_line: 'Forwards it' }, { admin: { brickWakeChoices, brickWakePreview }, botId: 'b1', userId: 'u1', notes, readOutside: true });
        expect(result.error).toContain('read something from outside');
        expect(notes).toEqual([]);
        expect(brickWakeChoices).not.toHaveBeenCalled();
    });

    it('is any reply that used a tool server or a tool that brings words in', () => {
        expect(readsOutside(WATCH_APP_TOOL, false)).toBe(false);
        expect(readsOutside(WATCH_APP_TOOL, true)).toBe(true);
        expect(readsOutside('offer_app', false)).toBe(false);
        expect(readsOutside('open_file', false)).toBe(true);
        expect(readsOutside('GMAIL_FETCH_EMAILS', true)).toBe(true);
    });
});
