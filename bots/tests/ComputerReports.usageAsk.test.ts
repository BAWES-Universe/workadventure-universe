import { describe, expect, it, vi } from 'vitest';
import { ComputerReports, FILE_TRIES, computerReportOf, type ComputerReport, type ComputerReportsApi, type ComputerSpeaker } from '../server/ComputerReports';
import { askForReport, type AskAnswer } from '../ai/UsageTools';

const raw = (over: Record<string, unknown> = {}) => ({
    key: 'computer-told:job-1:paused:1', jobId: 'job-1', botId: 'brick-1', matrixUserId: '@sara:chat.test', origin: { kind: 'dm', ref: '!dm:chat.test' },
    kind: 'paused', title: 'Visa form', writes: true, seconds: 300, seq: 1, waitingFor: null, ready: null, waitedFor: null, why: null, effects: [], files: [],
    handed: [], givenBack: false, pausedWhy: 'allowance', ...over,
});
const report = (over: Record<string, unknown> = {}): ComputerReport => {
    const one = computerReportOf(raw(over));
    if (!one) throw new Error('report dropped');
    return one;
};
const asked: AskAnswer = { status: 'asked', created: true, askedAt: '2026-12-17T09:14:00Z' };

function setup(reports: ComputerReport[], access: Array<'down' | 'ok'> = []) {
    const admin = {
        checkDmAccess: vi.fn(async () => (access.shift() === 'down'
            ? { allowed: false, reason: 'admin_api_error', user: null }
            : { allowed: true, reason: null, user: { uuid: 'person-a', name: null, isGuest: false } })),
        askForUsage: vi.fn(async (): Promise<AskAnswer> => asked),
        usageCostFacts: vi.fn(),
    };
    const order: string[] = [];
    const said: Array<{ key: string; text: string }> = [];
    const api: ComputerReportsApi = {
        reports: vi.fn(async () => reports),
        askForMore: vi.fn(async (one) => {
            order.push(`ask:${one.key}`);
            return askForReport(admin as never, one);
        }),
        keepTold: vi.fn(async () => true),
        keepUndeliverable: vi.fn(async () => true),
        keepFileDelivered: vi.fn(async () => true),
        file: vi.fn(async () => null),
    };
    const speaker: ComputerSpeaker = {
        say: vi.fn(async (_brick, _to, text, key) => {
            order.push(`say:${key}`);
            said.push({ key, text });
            return { ok: true as const, eventId: '$e' };
        }),
    };
    return { runner: new ComputerReports(api, speaker, { warn: () => undefined }), api, speaker, admin, order, said };
}

describe('a pause for the month asks for more as it is said', () => {
    it('makes the request before the words go out, so the same message tells how it went, and only for a pause for the month', async () => {
        const { runner, admin, order, said } = setup([report(), report({ key: 'computer-told:job-2:paused:1', jobId: 'job-2', pausedWhy: 'rule' }), report({ key: 'computer-told:job-3:done', jobId: 'job-3', kind: 'done', seq: null, pausedWhy: undefined })]);
        expect(await runner.tick()).toBe(3);
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith('brick-1', 'person-a', 'computer');
        expect(order.indexOf('ask:computer-told:job-1:paused:1')).toBeLessThan(order.indexOf('say:computer-told:job-1:paused:1'));
        expect(said[0].text).toContain('I asked the Universe team for more computer time.');
        expect(said[1].text).not.toContain('Universe team');
    });

    it('begins every request of the round before the first report is said, so a slow one never holds up the reading', async () => {
        const { runner, order } = setup([report({ key: 'computer-told:job-1:done', kind: 'done', seq: null, pausedWhy: undefined }), report({ key: 'computer-told:job-2:paused:1', jobId: 'job-2' })]);
        await runner.tick();
        expect(order[0]).toBe('ask:computer-told:job-2:paused:1');
        expect(order.indexOf('say:computer-told:job-1:done')).toBeGreaterThan(0);
    });

    it('waits a round when the person cannot be checked just now, a few rounds at most, and then says the report without a request line', async () => {
        const { runner, admin, said } = setup([report()], ['down', 'down', 'down', 'down', 'down', 'down']);
        for (let round = 1; round < FILE_TRIES; round++) {
            expect(await runner.tick()).toBe(0);
            expect(said).toEqual([]);
        }
        expect(await runner.tick()).toBe(1);
        expect(said).toHaveLength(1);
        expect(said[0].text).not.toContain('Universe team');
        expect(admin.askForUsage).not.toHaveBeenCalled();
        const again = setup([report()], ['down']);
        expect(await again.runner.tick()).toBe(0);
        expect(await again.runner.tick()).toBe(1);
        expect(again.said[0].text).toContain('I asked the Universe team for more computer time.');
    });

    it('never asks again for a report whose words already reached the chat and are only waiting for Orbit to take the mark', async () => {
        const { runner, api, admin, said } = setup([report()]);
        (api.keepTold as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
        await runner.tick();
        await runner.tick();
        expect(said.map((one) => one.key)).toEqual(['computer-told:job-1:paused:1', 'computer-told:job-1:paused:1']);
        expect(api.askForMore).toHaveBeenCalledTimes(1);
        expect(admin.askForUsage).toHaveBeenCalledTimes(1);
    });
});
