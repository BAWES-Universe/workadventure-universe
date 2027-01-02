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

    it('keeps copies and the day counting began only on a people milestone', () => {
        const more = { copies: 6, since: '2026-12-31T12:00:00.000Z', timeZone: 'Asia/Kuwait' };
        expect(goodNewsOf(news({ news: 'people', count: 25, ...more }))).toEqual(news({ news: 'people', count: 25, ...more }));
        expect(goodNewsOf(news({ news: 'people', count: 25, copies: 4, since: 'soon' }))).toEqual(news({ news: 'people', count: 25 }));
        expect(goodNewsOf(news({ news: 'made', count: 25, copies: 6, since: more.since }))).toEqual(news({ news: 'made', count: 25 }));
        // More copies than the milestone would not be "of them"
        expect(goodNewsOf(news({ news: 'people', count: 25, copies: 40 }))).toEqual(news({ news: 'people', count: 25 }));
        expect(goodNewsOf(news({ news: 'people', count: 25, copies: 25 }))).toEqual(news({ news: 'people', count: 25, copies: 25 }));
    });

    it('counts a long title in whole characters', () => {
        const short = '🎵'.repeat(41);
        expect(goodNewsText(news({ title: short }))).toBe(`"${short}" just got its first star.`);
        expect(goodNewsText(news({ title: '🎵'.repeat(81) }))).toBe(`"${'🎵'.repeat(79)}…" just got its first star.`);
    });

    it('is said in the approved words, with no name and no time, in the language of the title', () => {
        expect(goodNewsText(news())).toBe('"Moon Maze" just got its first star.');
        expect(goodNewsText(news({ news: 'people', count: 25 }))).toBe('"Moon Maze" just reached 25 people.');
        expect(goodNewsText(news({ news: 'people', count: 100, copies: 6 }))).toBe('"Moon Maze" just reached 100 people. 6 of them made their own copy.');
        expect(goodNewsText(news({ news: 'people', count: 25, since: '2026-12-31T22:00:00.000Z' }))).toBe('"Moon Maze" just reached 25 people since Dec 31.');
        // The person's own date: in Kuwait that hour is already the next day
        expect(goodNewsText(news({ news: 'people', count: 25, since: '2026-12-31T22:00:00.000Z', timeZone: 'Asia/Kuwait' }))).toBe('"Moon Maze" just reached 25 people since Jan 1.');
        expect(goodNewsText(news({ news: 'made', title: 'Language tutor', count: 25 }))).toBe('Your template "Language tutor" just reached 25 Bricks.');
        expect(goodNewsText(news({ news: 'trending' }))).toBe('"Moon Maze" is in Trending this week.');

        const title = 'متاهة القمر';
        expect(goodNewsText(news({ title }))).toBe('حصل «متاهة القمر» على نجمته الأولى.');
        expect(goodNewsText(news({ title, news: 'people', count: 25, copies: 6 }))).toBe('وصل عدد من فتحوا «متاهة القمر» إلى ٢٥. وصنع ٦ منهم نسخة خاصة بهم.');
        expect(goodNewsText(news({ title, news: 'people', count: 25, since: '2026-12-31T12:00:00.000Z' }))).toBe('وصل عدد من فتحوا «متاهة القمر» إلى ٢٥ منذ ٣١ ديسمبر.');
        expect(goodNewsText(news({ title, news: 'made', count: 25 }))).toBe('وصل عدد «البريكات» المصنوعة من قالبك «متاهة القمر» إلى ٢٥.');
        expect(goodNewsText(news({ title, news: 'trending' }))).toBe('«متاهة القمر» ضمن «صاعد الآن» هذا الأسبوع.');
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
