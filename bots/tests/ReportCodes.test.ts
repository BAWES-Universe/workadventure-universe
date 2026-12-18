import { it, expect, vi } from 'vitest';
import { newReportTurn, noteWhatRan, runReportTool } from '../ai/ReportTools';

it('distinguishes an earlier job from a failed start and ignores the supplied code', async () => {
    const sendBrickReport = vi.fn().mockResolvedValue({ sent: false, reason: 'refused' });
    for (const result of [{ earlier: true, started: false, done: true }, { started: false, success: false }]) {
        const turn = newReportTurn();
        noteWhatRan(turn, [{ name: 'use_computer', result }], { apps: new Map(), offered: new Set(['use_computer']) });
        await runReportTool({ kind: 'problem', area: 'computer', step: 'use_computer', code: 'private' }, { botId: 'synthetic', admin: { sendBrickReport }, notes: [], turn });
    }
    expect(sendBrickReport.mock.calls.map(([body]) => body.code)).toEqual(['stale_job', 'start_failed']);
});
