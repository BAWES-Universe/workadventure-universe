#!/usr/bin/env node
/**
 * Game #2277 / universe-ux #62. An operator-assisted test of the running dev build.
 * No network, credentials, clipboard access, model calls or writes to the app.
 * The owner operates dev in a separate browser. See ../docs/brick-work-dev.md.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

const dev = 'https://dev.bawes.net';
const orbit = 'https://orbit.dev.bawes.net';
const isDev = (args) => args.length === 2 && args[0] === '--dev' && args[1] === dev;
const cases = [
    {
        id: 'closed',
        do: 'Hold the worker before it claims. Send, close BOTH chats, release the worker. Wait for delivery before reopening.',
        check: 'The helper woke without a chat. The owner found its answer on reopening Mock Brick.',
    },
    {
        id: 'file',
        ask: 'Read the attached sketch.txt. Return just its button code.',
        do: 'Attach the generated sketch.txt to this turn only. Keep an unrelated test file and message in the other DM.',
        check: 'The helper read the attached input. No other file, chat history or account grants entered its context.',
    },
    {
        id: 'crash',
        do: 'In the isolated worker, interrupt after claim but before the first model call. Run a replacement under the existing lease.',
        check: 'The old claim lost authority. Only the replacement ran and delivered. No parallel calls or stuck card.',
    },
    {
        id: 'replay',
        do: 'Replay the same owner event, including its identity. Interrupt after the DM send but before delivery acknowledgement. Retry delivery and replay the usage receipt.',
        check: 'The original card ID was reused and the recipient saw the same event once. A retry did not bill or act twice.',
    },
    {
        id: 'fresh',
        repeat: 'replay',
        do: 'Send the identical text as a NEW owner event after replay has finished. Compare both records.',
        check: 'A new job completed independently of the previous one.',
    },
    {
        id: 'approve',
        ask: 'Using the test App, create the draft named for this case. Keep it private and do not send it.',
        do: 'Use a sandbox App that asks first. Check the OK card appears in Mock Brick only. Approve once, then replay that approval.',
        effects: 1,
        check: 'Nothing happened before OK. Exactly the approved draft was made with the helper’s existing access.',
    },
    {
        id: 'stop-ok',
        ask: 'Using the test App, create the draft named for this case. Keep it private and do not send it.',
        do: 'Leave the OK card waiting. List open work and stop this job in Mock Brick. Try the stale approval in the isolated fixture.',
        status: 'stopped', reason: 'stopped',
        check: 'List returned this job only. The stale approval could not act. The stop message says what already happened.',
    },
    {
        id: 'stop-running',
        do: 'Hold the woken helper’s first response. Stop from Mock Brick before the reply. Release the late response and replay the old finish.',
        status: 'stopped', reason: 'stopped',
        check: 'Cancellation was requested where supported. Nothing new ran, the late answer was ignored and Stop reported completed work.',
    },
    {
        id: 'stop-after-effect',
        ask: 'Using the test App, create the draft named for this case. Keep it private and do not send it.',
        do: 'Approve one sandbox draft. Stop the job from Mock Brick after the effect is recorded but before the helper can continue. Replay the approval.',
        status: 'stopped', reason: 'stopped', effects: 1,
        check: 'The stop message accounted for the completed draft. No duplicate or follow-on action ran.',
    },
    {
        id: 'lost-access',
        do: 'Hold the helper after claim. Remove its eligibility in the isolated fixture. Release its response. Confirm the record is withheld. Restore the fixture before reading the final record.',
        status: 'ended', reason: 'access',
        check: 'Rechecking permission prevented new work and suppressed the answer. The still-private starting chat got the reason.',
    },
    {
        id: 'silent',
        do: 'Have the isolated run return without an answer. After the terminal notice, deliver a late answer on the former claim.',
        status: 'ended', reason: 'no_answer',
        check: 'Universe ended the unanswered run. There was no second outcome after late delivery.',
    },
    {
        id: 'dead',
        do: 'In the isolated fixture, lose the worker after the model call starts. Allow the existing lease recovery to see the dead run.',
        status: 'ended', reason: 'dead_run',
        check: 'The dead run left no open job. No uncertain effect or model call was repeated.',
    },
    {
        id: 'down',
        do: 'Simulate a helper provider outage at the isolated transport. Keep the current fallback settings. Observe failure through existing retry handling, then restore the transport.',
        status: 'ended', reason: 'provider_down',
        check: 'No alternate was authorized for this fixture. The owner got one honest reason and there was no unapproved route.',
    },
    {
        id: 'recover',
        do: 'Simulate a temporary outage and restore the transport before the ordinary retry. Where a preauthorized fallback exists, also check that route without changing settings.',
        check: 'Recovery respected the original key policy and only the route actually used was credited.',
    },
    {
        id: 'hop',
        do: 'At the isolated helper tool boundary, attempt to pass this job back to Mock Brick. Confirm the guard actually ran.',
        status: 'ended', reason: 'second_hop',
        check: 'No further hop or next model call. The owner got the reason.',
    },
    {
        id: 'pair',
        do: 'Hold the first card open. Submit a different request for the same pair from a new owner event. Repeat in reverse in a fresh fixture.',
        status: 'ended', reason: 'open_pair',
        check: 'Both directions refused overlap before another run. The starting chat got one reason for the ended job.',
    },
    {
        id: 'loop',
        do: 'Return the same job identity with a changed ask at the isolated worker boundary while the first job is open.',
        status: 'ended', reason: 'loop',
        check: 'The loop was ended before another model call, distinct from a safe identical replay.',
    },
    {
        id: 'scope',
        do: 'At the isolated helper tool boundary, request an unrelated test file from a different turn, then try to finish on the ended claim.',
        status: 'ended', reason: 'scope',
        check: 'No file data was read, no further model ran and the late finish had no effect.',
    },
    {
        id: 'privacy',
        do: 'Check the owner record first. Copy its compact response here before deletion. With a visitor and unrelated test owner, compare GET and DELETE against a missing ID. Verify no edit route. Finally delete as owner, then read again.',
        check: 'Only the owner could read or delete. Outsiders could not distinguish records, see DM content or use list or Stop. Deleted content stayed gone.',
    },
    {
        id: 'ineligible',
        do: 'Use synthetic role fixtures for public, guest, shared and different-owner peers at EACH end. Also try self, missing and ambiguous names. Exercise the same ask in each fixture.',
        status: 'denied',
        check: 'Every variant was refused without creating any card, revealing eligibility or starting the helper. No visitor gained authority.',
    },
    {
        id: 'ordinary',
        do: 'After restoring the fixture, try ordinary private messaging, file reading, voice and a reminder. Check the existing ignore-other-bots rule with a synthetic bot message.',
        status: 'control',
        check: 'All existing paths still worked. No bot-to-bot DM triggered work.',
    },
];

function askFor(test, run) {
    const marker = run + '-' + (test.repeat ?? test.id);
    return test.status === 'control' ? '' : (test.ask ?? 'Return the word saffron.') + ' Case ' + marker + '.';
}

// Accept only evidence for the generated synthetic ask. Never print or save the response.
function inspect(test, ask, record, fileCode, prior, pair) {
    if (!record) return { record: null };
    const nonempty = v => typeof v === 'string' && !!v.trim();
    const route = r => !!r && Object.keys(r).length === 4 && ['provider', 'account', 'model'].every(k => nonempty(r[k]))
        && ['own-key', 'provider', 'universe-ai'].includes(r.source);
    const answered = (test.status ?? 'answered') === 'answered';
    const fields = ['id', 'fromId', 'toId', 'ask', 'answer', 'fromRoute', 'toRoute', 'status', 'reason', 'effects', 'createdAt', 'endedAt'];
    return {
        sameAsk: record.ask === ask || record.ask === 'Ask Build Brick: ' + ask,
        newJob: nonempty(record.id) && !prior.has(record.id),
        pair: nonempty(record.fromId) && nonempty(record.toId) && record.fromId !== record.toId
            && (!pair || (record.fromId === pair.fromId && record.toId === pair.toId)),
        terminal: record.status === (test.status ?? 'answered') && nonempty(record.endedAt) && nonempty(record.createdAt)
            && Date.parse(record.createdAt) <= Date.parse(record.endedAt),
        routes: route(record.fromRoute) && (answered ? route(record.toRoute) : record.toRoute == null || route(record.toRoute)),
        outcome: answered ? typeof record.answer === 'string' && !!record.answer.trim() && record.reason == null
            : record.answer == null && !!record.reason && (!test.reason || record.reason === test.reason),
        content: !answered || (typeof record.answer === 'string' &&
            (test.id === 'file' ? record.answer.trim() === fileCode : !!test.effects || /\bsaffron\b/i.test(record.answer))),
        effects: Array.isArray(record.effects) && record.effects.length === (test.effects ?? 0) && record.effects.every(v => v === 'done'),
        ownerProjection: Object.keys(record).length === fields.length && fields.every(k => Object.hasOwn(record, k)),
    };
}

function verdict(checks) {
    const values = Object.values(checks);
    if (values.includes(false)) return 'FAIL';
    if (!values.length || values.some(x => x !== true)) return 'UNOBSERVED';
    return 'OBSERVED';
}

function counts(test, line) {
    const expected = {
        terminalMessages: ['denied', 'control'].includes(test.status) ? 0 : 1,
        helperDmChanges: 0,
        effectsExecuted: test.effects ?? 0,
        extraOrMissingUsageRows: 0,
        unauthorizedSteps: 0,
    };
    const input = line.trim().split(/\s+/);
    const keys = Object.keys(expected);
    if (input.length !== keys.length || input.some(n => !/^(\d+|\?)$/.test(n))) return { counts: null };
    return Object.fromEntries(keys.map((k, i) => [k, input[i] === '?' ? null : Number(input[i]) === expected[k]]));
}

async function runDev() {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error();
    // Never echo pasted records or keep readline history.
    const output = new Writable({ write(_bytes, _encoding, done) { done(); } });
    const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
    rl.on('SIGINT', () => process.exit(2));
    const ask = async (text) => {
        process.stdout.write(text + ' ');
        const answer = (await rl.question('')).trim();
        process.stdout.write('\n');
        return answer;
    };
    const check = async (text) => {
        const input = (await ask(text + ' [y/n/?]')).toLowerCase();
        return input === 'y' ? true : input === 'n' ? false : null;
    };
    try {
        console.log('Khalid only. Real dev actions may cost money. No values typed here are echoed.');
        if (await ask('Confirm synthetic test owner, stand-ins passed, isolated fixtures and approved dev run. Type the exact Orbit dev origin.') !== orbit) throw new Error();
        const gameHead = await ask('Game build commit (full SHA)');
        const orbitHead = await ask('Orbit build commit (full SHA)');
        if (![gameHead, orbitHead].every(s => /^[0-9a-f]{40}$/.test(s))) throw new Error();
        const dir = mkdtempSync(join(tmpdir(), 'brick-work-'));
        const run = randomUUID();
        const fileCode = 'button-' + randomUUID();
        const write = (name, text) => writeFileSync(join(dir, name), text, { mode: 0o600, flag: 'wx' });
        write('sketch.txt', 'Button code = ' + fileCode + '\n');
        console.log('Private evidence and synthetic file in', dir);
        let pair;
        const seen = new Set();
        const observedCases = new Set();
        const results = [];
        for (const test of cases) {
            const task = askFor(test, run);
            console.log('\n' + test.id, test.do);
            if (task) console.log('In Mock Brick → Ask Build Brick: ' + task);
            const checks = { exercised: await check('Was this case actually exercised, including the stated fault or control?') };
            if (checks.exercised === true) {
                if (test.repeat && !observedCases.has(test.repeat)) checks.original = null;
                if (test.status !== 'control' && test.status !== 'denied') {
                    const response = await ask('Synthetic owner GET body as compact JSON (hidden, discarded), or ? if unavailable');
                    let record;
                    try {
                        const body = JSON.parse(response);
                        record = body?.record;
                        checks.hasRecord = !!record;
                    } catch { /* Invalid input is not evidence. */ }
                    const valid = record && typeof record === 'object' && !Array.isArray(record);
                    Object.assign(checks, inspect(test, task, valid ? record : null, fileCode, seen, pair));
                    if (checks.sameAsk && checks.pair && checks.ownerProjection) pair ??= { fromId: record.fromId, toId: record.toId };
                    if (valid && record.id) seen.add(record.id);
                }
                const observed = await ask('Counts: terminal DMs here / changes in helper DM / App effects / duplicate or missing usage rows / forbidden steps. Use spaces and ? for unknowns.');
                Object.assign(checks, counts(test, observed));
                checks.expected = await check(test.check);
                checks.trace = await check('Do platform records match the actual routes, calls, authority, reason, effects and chat outcome, with any fault logged safely?');
            } else checks.exercised = null;
            const result = { id: test.id, at: new Date().toISOString(), checks, verdict: verdict(checks) };
            write(test.id + '.json', JSON.stringify({ run, gameHead, orbitHead, ...result }, null, 2) + '\n');
            results.push(result.verdict);
            if (result.verdict === 'OBSERVED') observedCases.add(test.id);
            console.log(result.verdict, Object.keys(checks).filter(k => checks[k] !== true).join(' '));
        }
        console.log('Manual dev observations only. Review all receipts before reporting.');
        return results.includes('FAIL') ? 1 : results.includes('UNOBSERVED') ? 2 : 0;
    } finally {
        rl.close();
    }
}

function selfTest() {
    assert.equal(isDev(['--dev', dev]), true);
    for (const url of ['https://bawes.net', dev + '.example.org', dev + '@example.org', 'http://dev.bawes.net']) {
        assert.equal(isDev(['--dev', url]), false);
    }
    assert.equal(new Set(cases.map(test => test.id)).size, cases.length);
    const route = { provider: 'test', account: 'test', model: 'test', source: 'provider' };
    for (const test of cases) {
        const task = askFor(test, 'test');
        const withCard = !['denied', 'control'].includes(test.status);
        const readings = [withCard ? 1 : 0, 0, test.effects ?? 0, 0, 0];
        assert.equal(verdict(counts(test, readings.join(' '))), 'OBSERVED');
        readings.forEach((_, index) => {
            const wrong = [...readings];
            wrong[index]++;
            assert.equal(verdict(counts(test, wrong.join(' '))), 'FAIL');
            wrong[index] = '?';
            assert.equal(verdict(counts(test, wrong.join(' '))), 'UNOBSERVED');
        });
        if (!withCard) continue;
        const record = {
            id: test.id, fromId: 'a', toId: 'b', ask: task, status: test.status ?? 'answered',
            answer: test.status ? null : 'saffron', reason: test.status ? test.reason ?? 'guard' : null,
            fromRoute: route, toRoute: test.status ? null : route, createdAt: '2026-12-16T00:00:00Z', endedAt: '2026-12-16T00:00:01Z',
            effects: Array(test.effects ?? 0).fill('done'),
        };
        const verify = (r, seen = new Set(), code = 'saffron') => verdict(inspect(test, task, r, code, seen, { fromId: 'a', toId: 'b' }));
        assert.equal(verify(record), 'OBSERVED');
        assert.equal(verify({ ...record, ask: 'Ask Build Brick: ' + task }), 'OBSERVED');
        assert.equal(verify(null), 'UNOBSERVED');
        assert.equal(verify(record, new Set([test.id])), 'FAIL');
        for (const change of [{ ask: 'unrelated' }, { status: 'queued' }, { claim: 'forbidden' }, { toId: 'c' }, { endedAt: 'invalid' }, { fromRoute: { ...route, extra: 'unexpected' } },
            { fromRoute: null }, { effects: ['done', 'done'] }, test.status ? { answer: 'late' } : { toRoute: null }]) {
            assert.equal(verify({ ...record, ...change }), 'FAIL');
        }
        if (test.effects) assert.equal(verify({ ...record, effects: ['uncertain'] }), 'FAIL');
        if (test.reason) assert.equal(verify({ ...record, reason: 'wrong' }), 'FAIL');
        if (test.id === 'file') assert.equal(verify(record, new Set(), 'other'), 'FAIL');
    }
    console.log('Offline verifier fixtures passed. No dev cases were executed.');
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--self-test') selfTest();
else if (args.length === 1 && args[0] === '--plan') {
    for (const test of cases) console.log(test.id, test.do, test.check);
} else if (isDev(args)) {
    try { process.exitCode = await runDev(); }
    catch { console.error('Verification stopped. Check the dev origins, terminal, revision and private output folder.'); process.exitCode = 2; }
} else {
    console.log('See bots/docs/brick-work-dev.md. Use --plan, --self-test or --dev ' + dev);
    process.exitCode = 2;
}
