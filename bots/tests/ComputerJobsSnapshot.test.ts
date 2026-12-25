/**
 * The jobs tool reads the controls list and then the jobs read (the snapshot). When the snapshot shows a change, it is the account of what is live; when it is only a shorter or
 * emptier view (it keeps ten rows and drops those it cannot render), it is not (CodeRabbit on #2269, 52e8b7c4).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), request: vi.fn(), isAxiosError: () => false }, isAxiosError: () => false }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { controlAnswerOf, type ComputerControlAsk } from '../server/AdminApiService';
import { COMPUTER_JOBS_TOOL, newControlState, runComputerControlTool } from '../ai/ComputerControlTools';
import { ConfirmationQueue } from '../ai/ComputerTools';
import { computerJobsNote, type ComputerJobsNow, type LiveJobNow } from '../ai/ComputerJobsNow';

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const row = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, title, status: 'running', queuedFor: null, pausedAt: null, pausedWhy: null, stepLabel: 'Page 1', stepDone: 1, stepTotal: 5, waitingFor: null, control: 'brick', ...over });
const live = (id: string, title: string, over: Partial<LiveJobNow> = {}): LiveJobNow => ({ id, title, status: 'running', queuedFor: null, waitingFor: null, control: 'brick', stepDone: 1, stepTotal: 5, stepLabel: 'Page 1', startedAt: null, ...over });
const steps = { ok: true, job: { id: 'a', title: 'Visa form', status: 'running' }, steps: [{ seq: 1, label: 'Opened the site', at: null }] };

function run(controls: ReturnType<typeof row>[], snapshot: ComputerJobsNow, args: Record<string, unknown> = {}) {
    const asks: ComputerControlAsk[] = [];
    const controlComputerJobs = vi.fn(async (_bot: string, _user: string, ask: ComputerControlAsk) => {
        asks.push(ask);
        return controlAnswerOf(ask.action === 'activity' ? steps : { ok: true, view: { job: controls[0] ?? null, queued: controls.slice(1), on: true } });
    });
    const result = runComputerControlTool(COMPUTER_JOBS_TOOL, args, {
        admin: { controlComputerJobs }, botId: BRICK, userId: 'uuid-alice', state: newControlState(), confirmations: new ConfirmationQueue(), inbound: { eventId: '$msg:one' },
        jobsNow: async () => snapshot,
    });
    return { result, asks };
}

describe('the jobs read after the controls list', () => {
    it('keeps the steps of the job the person named when another job advanced meanwhile', async () => {
        const controls = [row('a', 'Visa form'), row('b', 'Taxi booking')];
        const { result, asks } = run(controls, { live: [live('a', 'Visa form'), live('b', 'Taxi booking', { stepDone: 3 })], ended: [] }, { job: 'Visa form' });
        expect(await result).toMatchObject({ job: 'a', stepsSoFar: ['Opened the site'] });
        expect(asks.filter((ask) => ask.action === 'activity')).toEqual([{ action: 'activity', jobId: 'a' }]);
    });

    it('never attaches the old job’s steps to a replacement attempt with another id', async () => {
        const controls = [row('a', 'Visa form')];
        const { result, asks } = run(controls, { live: [live('a2', 'Visa form', { continuesJobId: 'a' })], ended: [{ id: 'a', title: 'Visa form', status: 'failed', endedBy: 'error', endedAt: Date.now(), files: [], why: null }] }, { job: 'Visa form' });
        const said = await result;
        expect(said).not.toHaveProperty('stepsSoFar');
        expect(said).not.toHaveProperty('job');
        expect(asks.some((ask) => ask.action === 'activity')).toBe(false);
    });

    it.each([
        ['an empty read', { live: [], ended: [] }],
        ['a shorter read that says nothing of the missing jobs', { live: [live('a', 'Visa form')], ended: [] }],
    ])('%s is incomplete, not proof that work went away: the controls list stays the account of what is live', async (_name, snapshot) => {
        const controls = [row('a', 'Visa form'), row('b', 'Taxi booking'), row('c', 'Flights')];
        const said = await run(controls, snapshot as ComputerJobsNow).result;
        expect((said.jobs as unknown[]).length).toBe(3);
        expect(String(said.note)).not.toContain('Nothing is working');
    });

    it('a job the same read says ended is a change: the snapshot is the account', async () => {
        const controls = [row('a', 'Visa form'), row('b', 'Taxi booking')];
        const snapshot: ComputerJobsNow = { live: [live('a', 'Visa form')], ended: [{ id: 'b', title: 'Taxi booking', status: 'done', endedBy: null, endedAt: Date.now() - 60_000, files: [], why: null }] };
        const said = await run(controls, snapshot).result;
        expect(said.note).toBe(computerJobsNote(snapshot));
        expect(said).not.toHaveProperty('jobs');
    });

    it('keeps the reason a job is paused for when the snapshot is the account (the jobs read says only “paused”)', async () => {
        const controls = [row('a', 'Visa form', { status: 'queued', queuedFor: 'paused', pausedWhy: 'rule', stepLabel: 'Page 3' }), row('b', 'Taxi booking')];
        const snapshot: ComputerJobsNow = { live: [live('a', 'Visa form', { status: 'queued', queuedFor: 'paused', startedAt: 1 }), live('b', 'Taxi booking', { stepDone: 4 })], ended: [] };
        const note = String((await run(controls, snapshot).result).note);
        expect(note).toContain('it reached the spending limit they set');
        expect(note).not.toContain('only when they say resume');
        const allowance = [row('a', 'Visa form', { status: 'queued', queuedFor: 'paused', pausedWhy: 'allowance' }), row('b', 'Taxi booking')];
        expect(String((await run(allowance, snapshot).result).note)).toContain('computer time is used up');
        const person = [row('a', 'Visa form', { status: 'queued', queuedFor: 'paused', pausedWhy: 'person' }), row('b', 'Taxi booking')];
        expect(String((await run(person, snapshot).result).note)).toContain('only when they say resume');
    });

    it('a pause the person made after Orbit paused it for the allowance or a rule is theirs: the fresh read’s own reason wins over the controls list’s old one (CodeRabbit on c28ac7de)', async () => {
        const advanced = live('b', 'Taxi booking', { stepDone: 4 });
        for (const old of ['allowance', 'rule']) {
            const controls = [row('a', 'Visa form', { status: 'queued', queuedFor: 'paused', pausedWhy: old, stepLabel: 'Page 3' }), row('b', 'Taxi booking')];
            const snapshot: ComputerJobsNow = { live: [live('a', 'Visa form', { status: 'queued', queuedFor: 'paused', startedAt: 1, pausedWhy: 'person' }), advanced], ended: [] };
            const note = String((await run(controls, snapshot).result).note);
            expect(note).toContain('only when they say resume');
            expect(note).not.toContain('computer time is used up');
            expect(note).not.toContain('it reached the spending limit they set');
        }
    });

    it('a read that gives no reason (an older Orbit) still keeps the one the controls list knows', async () => {
        const controls = [row('a', 'Visa form', { status: 'queued', queuedFor: 'paused', pausedWhy: 'allowance', stepLabel: 'Page 3' }), row('b', 'Taxi booking')];
        const snapshot: ComputerJobsNow = { live: [live('a', 'Visa form', { status: 'queued', queuedFor: 'paused', startedAt: 1 }), live('b', 'Taxi booking', { stepDone: 4 })], ended: [] };
        expect(String((await run(controls, snapshot).result).note)).toContain('computer time is used up');
    });
});
