import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { externalClips, validate, variants, type Sample, type Trace } from './corpus.ts';
import { syntheticClips } from './fixtures.ts';
import { fakeDecision, replay, requestFor, workerReplay } from './replay.ts';
import { score } from './score.ts';
import { capture } from './capture.ts';

function match(value: object | undefined, fields: Record<string, unknown>) {
    assert.ok(value);
    for (const [key, expected] of Object.entries(fields)) assert.deepEqual(Reflect.get(value, key), expected);
}

const clips = syntheticClips();
const cases = clips.filter(c => c.sample.split === 'held-out');
const solo = cases.find(c => c.sample.scenario === 'solo-room')!;
const tune = clips.find(c => c.sample.split === 'tune')!;
const trace = solo.sample.traces.current!;
const marker = 'private-synthetic-marker';

describe('voice evaluation', () => {
    it('feeds the same PCM through each asynchronous connector without leaking labels', async () => {
        const pcm = solo.pcm.slice(0, 320);
        for (const variant of variants) {
            const chunks: number[] = [];
            const data = await capture(pcm, solo.sample, variant, settings => {
                assert.deepEqual(settings, requestFor(solo.sample, variant));
                assert.deepEqual(Object.keys(settings).sort(), ['checked', 'hints', 'strict']);
                return events => ({
                    pauseMs: 20,
                    push(samples) {
                        chunks.push(...samples);
                        if (chunks.length === 320) events.partial('one');
                    },
                    finish: () => { setImmediate(() => events.final('two')); },
                    close() {},
                });
            }, AbortSignal.timeout(5000));
            assert.deepEqual(chunks.slice(0, 320), [...pcm]);
            assert.deepEqual(data, { previews: [{ text: 'one' }], final: { text: 'two' }, pauseMs: 20 });
        }
    });

    it('keeps an internal pause shorter than the recorded provider endpoint in the same turn', () => {
        const pcm = new Int16Array(320 + 900 * 16 + 320);
        pcm.set(solo.pcm.slice(0, 320));
        pcm.set(solo.pcm.slice(0, 320), pcm.length - 320);
        const messages = workerReplay({ ...solo, pcm }, 'current', { ...trace, pauseMs: 1000 });
        assert.equal(messages.filter(m => m.type === 'user.turn').length, 1);
        match(messages.at(-1), { type: 'user.turn', outcome: 'final' });
    });

    it('cancels an unresponsive connector and excludes private error details', async () => {
        const controller = new AbortController();
        const close = mock.fn(() => { throw new Error(marker); });
        await assert.rejects(capture(solo.pcm, solo.sample, 'current', () => () => ({
            push() { controller.abort(new Error(marker)); },
            finish() {}, close,
        }), controller.signal), { message: 'cancelled' });
        assert.equal(close.mock.callCount(), 1);
    });

    it('sanitizes errors thrown by the connector while finishing an asynchronous capture', async () => {
        await assert.rejects(capture(solo.pcm.slice(0, 320), solo.sample, 'current', () => events => ({
            pauseMs: 20,
            push() {},
            finish() { setImmediate(() => events.final(marker)); },
            close() { throw new Error(marker); },
        }), AbortSignal.timeout(5000)), { message: 'capture_failed' });
    });

    it('validates labels and prevents speaker or session leakage before picking a split', () => {
        for (const field of ['speaker', 'session'] as const) {
            assert.throws(() => validate([tune.sample, { ...solo.sample, [field]: tune.sample[field] }]), /split_overlap/);
        }
        assert.throws(() => validate([tune.sample, { ...solo.sample, people: 0 }]), /bad_label/);
        assert.throws(() => validate([tune.sample]), /missing_split/);
    });

    it('loads external little-endian audio and refuses paths outside the dataset', () => {
        const dir = mkdtempSync(join(tmpdir(), 'voice-eval-'));
        try {
            const path = join(dir, 'set.jsonl');
            const save = (row: Sample) => writeFileSync(path, [tune.sample, row].map(r => JSON.stringify(r)).join('\n'));
            writeFileSync(join(dir, tune.sample.audio), Buffer.from([255, 255]));
            writeFileSync(join(dir, 'sample.pcm'), Buffer.from([1, 2]));
            save({ ...solo.sample, audio: 'sample.pcm' });
            const source = solo.sample.source;
            assert.deepEqual(externalClips(path, 'held-out', source)[0].pcm[0], 513);
            assert.throws(() => externalClips(path, 'held-out', { ...source, route: 'jev' }), /source_mismatch/);
            assert.throws(() => externalClips(path, 'held-out', { ...source, model: 'other' }), /source_mismatch/);
            assert.throws(() => fakeDecision(undefined), /missing_measurement/);
            save({ ...solo.sample, audio: path });
            assert.throws(() => externalClips(path, 'held-out', source), /bad_audio_path/);
        } finally {
            rmSync(dir, { force: true, recursive: true });
        }
    });

    it('keeps the audio constant while preparing each experimental arm', () => {
        const options = variants.map(v => requestFor(solo.sample, v));
        assert.deepEqual(options.map(o => o.hints), [[], ['ar', 'en'], ['ar', 'en'], ['ar', 'en']]);
        assert.deepEqual(options.map(o => o.strict), [false, false, true, false]);
        assert.deepEqual(options.map(o => o.checked), [false, false, false, true]);
        assert.deepEqual(requestFor({ ...solo.sample, fixed: 'fr' }, 'current').hints, ['fr']);
        assert.deepEqual(workerReplay({ ...solo, pcm: new Int16Array(320) }, 'current', trace), []);
        match(workerReplay(solo, 'current', trace).at(-1), { type: 'user.turn', outcome: 'final' });
    });

    it('reproduces the empty-final fallback without scoring it as a clean transcript', async () => {
        const last = { text: marker, wrong: true };
        const empty = { previews: [last], final: { text: '', wrong: false } };
        match(await replay(solo, 'current', empty), { wrongPreview: true, wrongFinal: true, published: true });
        const decide = mock.fn(fakeDecision('send'));
        match(await replay(solo, 'current', { ...empty, failure: true }, { decide }), { review: true, published: false });
        assert.equal(decide.mock.callCount(), 0);
    });

    it('stops for a missing recorded decision only when a clip reaches that step', async () => {
        const needs = { needsDecision: true };
        await assert.rejects(replay(solo, 'current', trace, needs), /missing_measurement/);
        const silent = { ...solo, pcm: new Int16Array(320) };
        assert.equal((await replay(silent, 'current', trace, needs)).published, false);
    });

    it('runs attention first, passes only permitted context, and fails privately', async () => {
        const decide = mock.fn(fakeDecision('timeout'));
        await replay({ ...solo, sample: { ...solo.sample, people: 2 } }, 'current', trace, { decide });
        assert.equal(decide.mock.callCount(), 0);
        match(await replay(solo, 'current', trace, { decide }), { published: false, review: true });
        assert.deepEqual(Object.keys(decide.mock.calls[0].arguments[0]).sort(), ['askedQuestion', 'brickName', 'line', 'people', 'secondsSinceReply']);
        assert.deepEqual((await replay(solo, 'current', trace, { decide: fakeDecision('clear') })).published, false);
    });

    it('distinguishes published, answered and unknown, and prices only measured usage', async () => {
        const sample = { ...solo.sample, reference: marker, scenario: marker };
        const measured: Trace = { ...trace, answered: false, delayMs: 80, usage: [{ units: 2, usdPerUnit: 0.01, source: 'https://example.invalid/' + marker }] };
        const [result] = await score([{ ...solo, sample: { ...sample, traces: { current: measured } } }], 'held-out', 'baseline');
        assert.deepEqual(result.sidePublished.count, 1);
        assert.deepEqual(result.sideAnswered, { count: 0, total: 1, rate: 0 });
        assert.deepEqual(result.usdPerListeningHour, 0.02 / result.listeningHours);
        assert.deepEqual(result.endToEndMs.median, 80);
        assert.ok(!JSON.stringify(result).includes(marker));
        const [unknown] = await score([solo], 'held-out', 'baseline');
        assert.deepEqual(unknown.sideAnswerUnknown, 1);
        assert.equal(unknown.usdPerListeningHour, null);
    });

    it('reports four language strata per variant and partitions all prompts', async () => {
        const results = await score(clips, 'held-out', 'fake', (c, v, t) => replay(c, v, t, { decide: fakeDecision(t.decision) }));
        assert.equal(results.length, 16);
        for (const row of results) {
            assert.deepEqual(row.promptSent.count + row.promptReviewed.count + row.promptLost.count, row.promptSent.total);
        }
        assert.ok(results.find(r => r.variant === 'current' && r.group === 'ar')!.wrongPreview.count > 0);
        assert.ok(results.find(r => r.variant === 'strict' && r.group === 'mixed')!.promptLost.count > 0);
    });
});
