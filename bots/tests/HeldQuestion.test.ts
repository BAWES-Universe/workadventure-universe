import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrickItemView } from '../server/AdminApiService';
import { answerHeldQuestion } from '../server/HeldQuestion';

type Row = BrickItemView & { heldSince: string | null };
const row = (overrides: Partial<Row> = {}): Row => ({
    id: 'private-id',
    kind: 'goal',
    words: 'private task words',
    cadence: { type: 'every', minutes: 480 },
    timeZone: 'Asia/Kuwait',
    heldSince: '2026-12-15T10:00:00Z',
    nextDueAt: '2026-12-15T14:49:00Z',
    state: 'on',
    setBy: 'you',
    lastRunAt: null,
    ...overrides,
});
const apiFor = (...items: Row[]) => ({ listBrickItems: vi.fn(async () => ({ ok: true as const, items })) });

describe('asking about a held check', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it.each(["why didn't it run?", 'Why didn’t it run?', ' Why did my check not run ? '])(
        'answers %s in the item clock without quoting the task',
        async (words) => {
            const api = apiFor(row());
            const answer = await answerHeldQuestion(api, 'brick', 'person', words);
            expect(api.listBrickItems).toHaveBeenCalledWith('brick', 'person');
            expect(answer).toContain('share of Universe AI');
            expect(answer).toContain('5:49 PM');
            expect(answer).not.toContain('private');
        }
    );

    it.each(['لماذا لم تعمل المهمة؟', 'لماذا لم يتم تنفيذ الفحص؟', 'ليش ما اشتغل؟'])('answers %s in Arabic', async (words) => {
        const answer = await answerHeldQuestion(apiFor(row({ kind: 'watch' })), 'brick', 'person', words);
        expect(answer).toContain('سأحاول مجددًا');
        expect(answer).toContain(
            new Intl.DateTimeFormat('ar-KW', { timeZone: 'Asia/Kuwait', hour: 'numeric', minute: '2-digit' }).format(new Date(row().nextDueAt!))
        );
    });

    it('gives the earliest held retry, including the local date when it crosses midnight', async () => {
        const api = apiFor(row({ nextDueAt: '2026-12-16T13:00:00Z' }), row({ kind: 'schedule', nextDueAt: '2026-12-15T22:20:00Z' }));
        expect(await answerHeldQuestion(api, 'b', 'u', "why didn't it run?")).toContain('1:20 AM on Dec 16');
    });

    it('does no lookup for another topic or an embedded question', async () => {
        const api = apiFor(row());
        for (const words of ['why was it late?', "why didn't it run my script?", 'ليش ما اشتغل التلفزيون؟']) {
            expect(await answerHeldQuestion(api, 'b', 'u', words)).toBeUndefined();
        }
        expect(api.listBrickItems).not.toHaveBeenCalled();
    });

    it('ignores reminders, inactive, stale and unreadable holds', async () => {
        const api = apiFor(
            row({ kind: 'reminder' }),
            row({ state: 'paused' }),
            row({ state: 'done' }),
            row({ state: 'deleted' }),
            row({ heldSince: null }),
            row({ heldSince: 'bad' }),
            row({ heldSince: '2026-12-15T12:05:00Z' }),
            row({ nextDueAt: null }),
            row({ nextDueAt: 'bad' }),
            row({ nextDueAt: '2026-12-15T12:00:00Z' })
        );
        expect(await answerHeldQuestion(api, 'b', 'u', "why didn't it run?")).toBeUndefined();
        expect(await answerHeldQuestion(apiFor(row({ timeZone: 'bad' })), 'b', 'u', "why didn't it run?")).toBeUndefined();
    });

    it('falls through when Orbit refuses or cannot be read', async () => {
        const refused = { listBrickItems: async () => ({ ok: false as const, status: 403, error: 'denied' }) };
        const offline = {
            listBrickItems: async () => {
                throw new Error('offline');
            },
        };
        for (const api of [refused, offline, apiFor()]) {
            expect(await answerHeldQuestion(api, 'b', 'u', "why didn't it run?")).toBeUndefined();
        }
    });
});
