import { it, expect, vi } from 'vitest';
import { MAX_SEND_TRIES, deliverReports, diagnosticEvent, fixNoticeWords, forgetReportTries, saidNotices } from '../server/ReportDelivery';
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


const observation = {
    key: 'a'.repeat(32), kind: 'problem', area: 'computer', tool: 'use_computer',
    failure: 'failed', code: 'stale_job', retried: true, release: 'v1.44.3',
};

it('projects only fixed dimensions at the final envelope boundary', () => {
    const dirty = {
        ...observation,
        server_name: 'private', user: { ip_address: 'private' }, request: { url: 'private' },
        extra: { words: 'private' }, breadcrumbs: [{ message: 'private' }], tags: { owner: 'private' },
    };
    expect(diagnosticEvent(dirty)).toEqual({
        event_id: observation.key,
        message: 'brick_report',
        level: 'warning',
        release: observation.release,
        fingerprint: ['problem', 'computer', 'use_computer', 'failed', 'stale_job'],
        tags: {
            'report.kind': 'problem', 'report.area': 'computer', 'report.tool': 'use_computer',
            'report.failure': 'failed', 'report.code': 'stale_job', 'report.retried': '1',
        },
    });
    for (const key of ['tool', 'failure', 'code', 'kind', 'area', 'retried', 'key']) {
        expect(diagnosticEvent({ ...dirty, [key]: 'private' })).toBeUndefined();
    }
    expect(diagnosticEvent({ ...dirty, tool: 'read_page' })).toBeUndefined();
    expect(diagnosticEvent({ ...dirty, release: 'private' })).not.toHaveProperty('release');
});

it('a different Brick can look up a symptom without sending a report or reading a receipt', async () => {
    const sendBrickReport = vi.fn();
    const lookupReportCase = vi.fn().mockResolvedValue({ status: 'working', frequency: 'recurring', cameBack: true, key: 'private', words: 'private' });
    const context = { botId: 'second', userId: 'owner-uuid', admin: { lookupReportCase, sendBrickReport }, notes: [] };
    const lookup = { tool: 'use_computer', code: 'stale_job' };
    const answer = await runReportTool({ kind: 'problem', area: 'computer', effect: 'stopped', lookup }, context);
    expect(lookupReportCase).toHaveBeenCalledWith(lookup.tool, lookup.code, 'stopped');
    expect(answer).toEqual({ sent: false, found: true, ...lookup, effect: 'stopped', status: 'working', frequency: 'recurring', cameBack: true });
    await runReportTool({ kind: 'problem', area: 'computer', lookup: { ...lookup, code: 'private' } }, context);
    expect(lookupReportCase).toHaveBeenCalledTimes(1);
    expect(sendBrickReport).not.toHaveBeenCalled();
    expect(context.notes).toEqual([]);
});

it('a report closed as works-as-meant is found with that status, not as unknown', async () => {
    const lookupReportCase = vi.fn().mockResolvedValue({ status: 'not_a_problem', frequency: 'recorded' });
    const context = { botId: 'second', userId: 'owner-uuid', admin: { lookupReportCase, sendBrickReport: vi.fn() }, notes: [] };
    const lookup = { tool: 'use_computer', code: 'stale_job' };
    expect(await runReportTool({ kind: 'problem', area: 'computer', effect: 'stopped', lookup }, context)).toMatchObject({ found: true, status: 'not_a_problem' });
});

it('a symptom is looked up only in the Brick owner\'s own chat, never in anyone else\'s', async () => {
    const lookupReportCase = vi.fn().mockResolvedValue({ status: 'fixed', frequency: 'recorded' });
    const sendBrickReport = vi.fn();
    const lookup = { tool: 'use_computer', code: 'stale_job' };
    // No owner in this chat (a guest, or someone else talking to a room Brick): nothing is read and nothing says whether a symptom is known
    const other = { botId: 'first', admin: { lookupReportCase, sendBrickReport }, notes: [] };
    expect(await runReportTool({ kind: 'problem', area: 'computer', lookup }, other)).toEqual({ sent: false, found: false });
    expect(lookupReportCase).not.toHaveBeenCalled();
    const owner = { ...other, userId: 'owner-uuid' };
    expect(await runReportTool({ kind: 'problem', area: 'computer', lookup }, owner)).toMatchObject({ found: true, status: 'fixed' });
    expect(lookupReportCase).toHaveBeenCalledTimes(1);
});

it('stops sending a diagnostic nobody takes (no Sentry) after a bounded number of tries, and still delivers the notice', async () => {
    forgetReportTries();
    const notice = { key: 'c'.repeat(64), address: 'fixture', botId: 'first', release: 'v1.44.3' };
    const work = vi.fn().mockResolvedValue({ diagnostic: observation, notice });
    const send = vi.fn().mockResolvedValue(false);
    const say = vi.fn().mockResolvedValue(true);
    for (let tick = 0; tick < MAX_SEND_TRIES + 4; tick++) await deliverReports(work, say, send, 'v1.44.3');
    expect(send).toHaveBeenCalledTimes(MAX_SEND_TRIES);
    expect(work.mock.calls.filter(([body]) => (body as { action: string }).action === 'event')).toEqual([]);
    // The notice was taken once, so later offers are only acknowledged
    expect(say).toHaveBeenCalledTimes(1);
    // A diagnostic that goes through later is acknowledged as before, and its tries are forgotten
    forgetReportTries();
    send.mockResolvedValueOnce(true);
    await deliverReports(work, say, send, 'v1.44.3');
    expect(work.mock.calls.some(([body]) => (body as { action: string }).action === 'event')).toBe(true);
});

it('only successful deliveries are acknowledged and retries reuse both transaction keys', async () => {
    const notice = { key: 'b'.repeat(64), address: 'fixture', botId: 'first', release: 'v1.44.3' };
    const work = vi.fn().mockResolvedValue({ diagnostic: observation, notice });
    const send = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(true);
    const say = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    await deliverReports(work, say, send, 'branch@000000');
    expect(work.mock.calls).toEqual([[{ action: 'claim', release: undefined }]]);
    await deliverReports(work, say, send, notice.release);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(say.mock.calls[0]).toEqual(say.mock.calls[1]);
    expect(say.mock.calls[0][3]).toBe(notice.key);
    expect(work.mock.calls.slice(1)).toEqual([
        [{ action: 'claim', release: notice.release }],
        [{ action: 'event', key: observation.key }],
        [{ action: 'notice', key: notice.key }],
    ]);
});

it('an App status maps to fixed reasons even when it copies a computer result', async () => {
    const sendBrickReport = vi.fn().mockResolvedValue({ sent: false, reason: 'refused' });
    for (const status of [400, 429]) {
        const turn = newReportTurn();
        const result = { status, earlier: true, done: true, started: false, note: 'private' };
        noteWhatRan(turn, [{ name: 'custom', result }], { apps: new Map([['custom', {}]]), offered: new Set(['custom']) });
        await runReportTool({ kind: 'problem', area: 'apps', step: 'custom' }, { botId: 'synthetic', admin: { sendBrickReport }, notes: [], turn });
    }
    expect(sendBrickReport.mock.calls.map(([body]) => body.code)).toEqual(['app_http_400', 'app_rate_limited']);
    expect(JSON.stringify(sendBrickReport.mock.calls)).not.toContain('private');
});

it('after a lost acknowledgement tries only the acknowledgement: no second send, no second notice on any bot server', async () => {
    forgetReportTries();
    const notice = { key: 'd'.repeat(64), address: 'fixture', botId: 'first', release: 'v1.44.3' };
    const work = vi.fn((body: object) =>
        (body as { action: string }).action === 'claim' ? Promise.resolve({ diagnostic: observation, notice }) : Promise.reject(new Error('lost'))
    );
    const send = vi.fn().mockResolvedValue(true);
    const say = vi.fn().mockResolvedValue(true);
    const hashes = new Map<string, Record<string, string>>();
    const redis = () => ({
        hGetAll: async (key: string) => hashes.get(key) ?? {},
        hSet: async (key: string, field: string, value: string) => hashes.set(key, { [field]: value }),
        expire: async () => 1,
    });
    for (let tick = 0; tick < MAX_SEND_TRIES + 2; tick++) await deliverReports(work, say, send, 'v1.44.3', saidNotices(redis));
    expect(send).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledTimes(1);
    expect(work.mock.calls.filter(([body]) => (body as { action: string }).action === 'notice')).toHaveLength(MAX_SEND_TRIES + 2);
});

it('keeps the count of every diagnostic it has tried, however many came after', async () => {
    forgetReportTries();
    const rows = Array.from({ length: 600 }, (_, index) => ({ ...observation, key: index.toString(16).padStart(observation.key.length, '0') }));
    const send = vi.fn().mockResolvedValue(false);
    for (let round = 0; round < MAX_SEND_TRIES + 2; round++) {
        for (const diagnostic of rows) await deliverReports(vi.fn().mockResolvedValue({ diagnostic }), vi.fn(), send, 'v1.44.3');
    }
    expect(send).toHaveBeenCalledTimes(rows.length * MAX_SEND_TRIES);
});

it('tells of a built idea as an idea, not as a fixed problem', async () => {
    forgetReportTries();
    const notice = { key: 'e'.repeat(64), address: 'fixture', botId: 'first', release: 'v1.44.3', idea: true };
    const say = vi.fn().mockResolvedValue(true);
    await deliverReports(vi.fn().mockResolvedValue({ notice }), say, vi.fn(), 'v1.44.3', saidNotices());
    expect(say.mock.calls[0][2]).toBe('Your suggestion is now available in v1.44.3.\nأصبح اقتراحك متاحًا في الإصدار v1.44.3.');
});

it('names the problem and speaks the reader\'s language alone, and both when it is not known', () => {
    const release = 'v1.44.3';
    const title = { en: 'Computer returned an earlier job', ar: 'أعاد الكمبيوتر مهمة سابقة' };
    const en = 'We fixed “Computer returned an earlier job”. The fix is live in v1.44.3.';
    const ar = 'أصلحنا مشكلة «أعاد الكمبيوتر مهمة سابقة». الإصلاح متاح الآن في الإصدار v1.44.3.';
    expect(fixNoticeWords({ release, title, lang: 'en' })).toBe(en);
    expect(fixNoticeWords({ release, title, lang: 'ar' })).toBe(ar);
    expect(fixNoticeWords({ release, title })).toBe(`${en}\n${ar}`);
    expect(fixNoticeWords({ release, lang: 'en' })).toBe('A problem you reported is fixed in v1.44.3.');
    expect(fixNoticeWords({ release, lang: 'ar' })).toBe('تم إصلاح مشكلة أبلغت عنها في الإصدار v1.44.3.');
    // An idea is not named, and neither is a name that is not one short line
    expect(fixNoticeWords({ release, idea: true, title, lang: 'en' })).toBe('Your suggestion is now available in v1.44.3.');
    for (const bad of [{ en: 'two\nlines', ar: title.ar }, { en: title.en, ar: '' }, { en: 'x'.repeat(151), ar: title.ar }, { en: 7, ar: title.ar }]) {
        expect(fixNoticeWords({ release, title: bad as { en: string; ar: string }, lang: 'en' })).toBe('A problem you reported is fixed in v1.44.3.');
    }
});

it('remembers a notice another server said, so it is not said again while the shared store is away', async () => {
    let away = false;
    const redis = { hGetAll: vi.fn(async () => { if (away) throw new Error('away'); return { at: '1' }; }), hSet: vi.fn(), expire: vi.fn() };
    const said = saidNotices(() => redis as never);
    expect(await said.has('f'.repeat(64))).toBe(true);
    away = true;
    expect(await said.has('f'.repeat(64))).toBe(true);
});

it('says a fix by a setting with no version, and tells Orbit it was said', async () => {
    forgetReportTries();
    // Orbit leaves the version out when there is none
    const notice = { key: 'f'.repeat(64), address: 'fixture', botId: 'first' };
    const work = vi.fn().mockResolvedValue({ notice });
    const say = vi.fn().mockResolvedValue(true);
    await deliverReports(work, say, vi.fn(), 'v1.44.3', saidNotices());
    expect(say.mock.calls[0][2]).toBe('A problem you reported is fixed.\nتم إصلاح مشكلة أبلغت عنها.');
    expect(work.mock.calls.at(-1)).toEqual([{ action: 'notice', key: notice.key }]);
});
