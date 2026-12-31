/** A Brick tells its person good news about their work: Orbit's answer in, fixed words out, confirmed only after they went. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { BrickGoodNews, goodNewsOf, goodNewsText, transactionIdOfNews, type GoodNews } from '../server/BrickGoodNews';
import type { BrickSpeaker } from '../server/BrickRunner';

const news = (over: Partial<GoodNews> = {}): GoodNews => ({
    id: 'news-1',
    brickId: 'brick-1',
    userId: 'sara-uuid',
    matrixUserId: '@sara:matrix.test',
    news: 'first_star',
    title: 'Moon Maze',
    ...over,
});

describe('good news from Orbit', () => {
    it('keeps only what can be said, and never a milestone under five', () => {
        expect(goodNewsOf(news())).toEqual(news());
        expect(goodNewsOf(news({ news: 'people', count: 27 }))).toEqual(news({ news: 'people', count: 27 }));
        expect(goodNewsOf(news({ news: 'people' }))).toBeNull();
        expect(goodNewsOf(news({ news: 'made', count: 0 }))).toBeNull();
        expect(goodNewsOf({ ...news(), title: '' })).toBeNull();
        expect(goodNewsOf({ ...news(), news: 'nothing' })).toBeNull();
    });

    it('is said with no name and no time, in the language of the title', () => {
        expect(goodNewsText(news())).toBe('Good news: "Moon Maze" got its first star.');
        expect(goodNewsText(news({ news: 'people', count: 25 }))).toBe('Good news: 25 people have opened "Moon Maze".');
        expect(goodNewsText(news({ news: 'made', count: 5 }))).toBe('Good news: 5 Bricks have been made from your template "Moon Maze".');
        expect(goodNewsText(news({ news: 'trending' }))).toBe('Good news: "Moon Maze" is in Trending this week.');
        expect(goodNewsText(news({ title: 'متاهة القمر' }))).toBe('خبر سار: حصل «متاهة القمر» على أول نجمة.');
        expect(goodNewsText(news({ title: `Long\n${'x'.repeat(200)}` })).length).toBeLessThan(120);
    });

    const speaker = (answer: Awaited<ReturnType<BrickSpeaker['say']>>) => {
        const say = vi.fn(async () => answer);
        return { say };
    };

    it('confirms after it went out, under its own id', async () => {
        const keepTold = vi.fn(async () => true);
        const out = speaker({ ok: true, eventId: '$1' });
        await new BrickGoodNews({ claim: async () => [news()], keepTold }, out).tick();
        expect(out.say).toHaveBeenCalledWith('brick-1', '@sara:matrix.test', goodNewsText(news()), transactionIdOfNews('news-1'));
        expect(keepTold).toHaveBeenCalledWith('news-1');
    });

    it('leaves a send that may yet work, and closes one that never can', async () => {
        const keepTold = vi.fn(async () => true);
        await new BrickGoodNews({ claim: async () => [news()], keepTold }, speaker({ ok: false, reason: 'unsure' }), { warn: vi.fn() }).tick();
        expect(keepTold).not.toHaveBeenCalled();
        await new BrickGoodNews({ claim: async () => [news()], keepTold }, speaker({ ok: false, reason: 'no_chat' }), { warn: vi.fn() }).tick();
        expect(keepTold).toHaveBeenCalledWith('news-1');
    });

    it('never throws when Orbit cannot be asked', async () => {
        const warn = vi.fn();
        const out = speaker({ ok: true, eventId: '$1' });
        await new BrickGoodNews({ claim: async () => Promise.reject(new Error('down')), keepTold: vi.fn() }, out, { warn }).tick();
        expect(warn).toHaveBeenCalled();
        expect(out.say).not.toHaveBeenCalled();
    });
});
