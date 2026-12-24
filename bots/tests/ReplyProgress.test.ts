/**
 * Never silent while a reply is being made (#2346): "Thinking…" after a few seconds of it, "Working…" when nothing has
 * come for longer, how far a file written in parts has got, and Stop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplyProgress } from '../ai/ReplyProgress';
import { withNearbySteps } from '../behaviors/NearbySteps';
import type { AIStreamChunk, DraftBuild } from '../ai/types';

const build = (done: number, state: DraftBuild['state'] = 'building'): DraftBuild => ({ id: 'draft-1', title: 'Tap', kind: 'app', done, total: 8, state });

describe('the line while a reply is being made', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
    });
    afterEach(() => vi.useRealTimers());

    const watch = () => {
        const shown: string[] = [];
        const progress: ReplyProgress = new ReplyProgress(() => shown.push(progress.steps!.field().line));
        return { progress, shown };
    };

    it('says nothing of a quick thought', () => {
        const { progress, shown } = watch();
        progress.thinking();
        vi.advanceTimersByTime(2000);
        expect(progress.moved()).toBe(false);
        vi.advanceTimersByTime(20_000);
        expect(shown).toEqual([]);
        expect(progress.steps).toBeUndefined();
    });

    it('says "Thinking" after three seconds, then "Thought for" once the answer came', () => {
        const { progress, shown } = watch();
        progress.thinking();
        vi.advanceTimersByTime(3000);
        expect(shown).toEqual(['Thinking']);
        expect(progress.steps!.field().now).toEqual({ what: 'thinking', since: 1_000_000 });
        vi.advanceTimersByTime(9000);
        expect(progress.moved()).toBe(true);
        expect(progress.steps!.field().line).toBe('Writing the answer');
        progress.steps!.end();
        expect(progress.steps!.field()).toMatchObject({ state: 'done', line: 'Thought for 12 s', thoughtMs: 12_000 });
    });

    it('says "Working" when nothing at all has come for ten seconds', () => {
        const { progress, shown } = watch();
        vi.advanceTimersByTime(10_000);
        expect(shown).toEqual(['Working']);
        progress.moved();
        progress.steps!.end();
        expect(progress.steps!.field().line).toBe('Worked for 10 s');
    });

    it('names the part being written and thought about', () => {
        const { progress, shown } = watch();
        progress.build(build(2));
        expect(shown.at(-1)).toBe('Writing part 3 of 8');
        progress.thinking();
        expect(shown.at(-1)).toBe('Thinking about part 3 of 8');
        expect(progress.steps!.field().build).toMatchObject({ done: 2, total: 8, state: 'building' });
        progress.moved();
        progress.build(build(2, 'unfinished'));
        progress.steps!.end();
        expect(progress.steps!.field().line).toMatch(/^Couldn't finish · /);
        expect(progress.steps!.field().build).toMatchObject({ done: 2, total: 8, state: 'unfinished' });
    });

    it('keeps the finished parts of a stopped or failed reply, and shows no card before the first one', () => {
        const stopped = watch();
        stopped.progress.build(build(3));
        stopped.progress.steps!.stop(1_005_000, true);
        expect(stopped.progress.steps!.field()).toMatchObject({ line: 'Stopped after 5 s', byPerson: true, build: { done: 3, state: 'unfinished' } });

        const early = watch();
        early.progress.build(build(0));
        early.progress.steps!.stop(1_005_000);
        expect(early.progress.steps!.field().line).toBe("Couldn't finish · 5 s");
        expect(early.progress.steps!.field().build).toBeUndefined();
    });

    it('keeps saying which file was saved, so the chat drops an earlier card of it', () => {
        const { progress } = watch();
        progress.build(build(7));
        progress.build(build(0, 'done'));
        progress.steps!.end();
        expect(progress.steps!.field().build).toMatchObject({ id: 'draft-1', state: 'done' });
    });

    it('shows nothing once the reply is over', () => {
        const { progress, shown } = watch();
        progress.thinking();
        progress.close();
        vi.advanceTimersByTime(60_000);
        expect(shown).toEqual([]);
    });
});

describe('the line in nearby chat', () => {
    it('says who asked, so only they are offered Stop, and that they stopped it', async () => {
        vi.useFakeTimers();
        const sent: any[] = [];
        const stopper = new AbortController();
        async function* stream(): AsyncGenerator<AIStreamChunk> {
            yield { content: '', done: false, build: build(1) };
            stopper.abort();
        }
        const out = withNearbySteps(stream(), {
            shouldShow: async () => false,
            send: (_id, _text, isFinal, field) => sent.push({ isFinal, field }),
            newResponseId: () => 'r1',
            aborted: () => stopper.signal.aborted,
            askedBy: 7,
        });
        for await (const _chunk of out) void _chunk;
        expect(sent[0]).toMatchObject({ isFinal: false, field: { askedBy: 7, build: { done: 1, total: 8 } } });
        expect(sent.at(-1)).toMatchObject({ isFinal: true, field: { state: 'stopped', byPerson: true } });
        vi.useRealTimers();
    });
});
