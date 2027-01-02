import { describe, expect, it } from 'vitest';
import { Counters } from '../src/counters.ts';
import { Recognition } from '../src/recognition.ts';
import type { RecognizerEvents } from '../src/recognizer.ts';
import type { OutgoingMessage } from '../src/session.ts';
import { checkTranscript, type TranscriptRule } from '../src/transcript.ts';
import { checkMessage } from '../src/validate.ts';

const expected = ['ar', 'en'];
// Test data exercises the two decision paths. No production threshold is estimated from these examples.
const both: TranscriptRule = { rejectUnexpectedLanguage: true, minConfidence: 0.5 };

describe('revision evidence', () => {
    it.each(['أهلا', 'hello', 'نعم Sam', 'ليلى', '1', '٣', 'no', 'はい', 'да', 'Bonjour'])('keeps %s without a calibrated rejection', (text) => {
        expect(checkTranscript(text, [{ text, language: 'fr', confidence: 0 }], expected)).toEqual({ kind: 'words', text });
        expect(checkTranscript(text, undefined, expected, both).kind).toBe('words');
    });

    it('never treats missing language or confidence as evidence, and preserves mixed speech', () => {
        const word = { text: 'مرحبا', language: 'ar', confidence: 0.02 };
        const name = { text: ' John', language: 'en', confidence: 0.1 };
        expect(checkTranscript('مرحبا John', [word, name], expected, both).kind).toBe('words');
        expect(checkTranscript('Hola', [{ text: 'Hola', language: 'es' }], expected, both).kind).toBe('words');
        expect(checkTranscript('Hola', [{ text: 'Hola', confidence: 0 }], expected, both).kind).toBe('words');
        expect(checkTranscript('Hola', [{ text: 'Hola', language: 'und', confidence: 0 }], expected, both).kind).toBe('words');
        expect(checkTranscript('Hola', [{ text: 'Hola', language: 'es', confidence: 1 }], expected, both).kind).toBe('words');
        expect(checkTranscript('Hola', [{ text: 'Hola', language: 'es', confidence: 0 }], [], both).kind).toBe('words');
    });

    it.each([['шум', 'ru'], ['杂音', 'zh']])('can suppress labelled noise %s given a rule, independent of alphabet', (text, language) => {
        const tokens = [{ text, language, confidence: 0 }];
        expect(checkTranscript(text, tokens, expected, both)).toEqual({ kind: 'rejected', reason: 'confidence' });
        expect(checkTranscript(text, tokens, expected, { rejectUnexpectedLanguage: true })).toEqual({ kind: 'rejected', reason: 'language' });
        expect(checkTranscript(text, tokens, [language], both).kind).toBe('words');
    });
});

function setup(calibration?: TranscriptRule) {
    const counters = new Counters();
    const sent: OutgoingMessage[] = [];
    const languages = ['ar'];
    let events!: RecognizerEvents;
    const worker = new Recognition({
        counters,
        maxUtteranceMs: 40,
        calibration,
        languagesFor: () => languages,
        factory: (e, snapshot) => {
            expect(snapshot).toEqual(['ar']);
            events = e;
            return { push() {}, finish() {}, close() {} };
        },
        send: (m) => {
            expect(checkMessage('fromWorker', { ...m, sessionId: 's' })).toBeNull();
            sent.push(m);
        },
    });
    const feed = (droppedMs = 0) => worker.sink({ participantId: 'one', epoch: 1, pcm16k: new Int16Array(320).fill(1200), droppedMs });
    feed();
    return { events, worker, counters, sent, feed, languages };
}

describe('every transcript exit', () => {
    it.each(['cap', 'gap', 'provider', 'path', 'stop', 'end', 'empty', 'final'] as const)('never offers a retracted partial on %s', (exit) => {
        const { events, worker, counters, sent, feed } = setup();
        events.partial('old words');
        events.partial('[music]');
        events.partial('[noise]');
        expect(sent.filter(m => m.type === 'user.retracted')).toEqual([{ type: 'user.retracted', participantId: 'one', epoch: 1, turnId: '1-1' }]);
        expect(counters.get('speech_partial_suppressed_non_speech')).toBe(2);
        switch (exit) {
            case 'cap': feed(); break;
            case 'gap':
                worker.sink({ participantId: 'one', epoch: 1, pcm16k: new Int16Array(16), droppedMs: 500 });
                events.final('');
                break;
            case 'provider': events.failed('old words'); break;
            case 'path': worker.interrupt('one', 1, 'lost', 'path'); break;
            case 'stop': worker.interruptAll('lost', 'stopped'); break;
            case 'end': worker.interruptEpoch(1, 'cleared'); break;
            case 'empty': events.final(''); break;
            case 'final': events.final('[silence]'); break;
        }
        events.final('late');
        const turns = sent.filter(m => m.type === 'user.turn');
        expect(turns).toHaveLength(1);
        expect(turns[0].outcome).toBe('cleared');
        expect(turns[0]).not.toHaveProperty('text');
        expect(counters.get('speech_clear_non_speech')).toBe(1);
        expect(JSON.stringify(counters.snapshot())).not.toMatch(/old words|music|noise|silence/);
        worker.dispose();
    });

    it.each(['gap', 'failed', 'final'] as const)('checks %s before falling back to a good preview', (exit) => {
        const { events, worker, counters, sent } = setup({ rejectUnexpectedLanguage: true });
        events.partial('أهلا');
        const tokens = [{ text: 'wrong', language: 'ru' }];
        if (exit === 'gap') worker.sink({ participantId: 'one', epoch: 1, pcm16k: new Int16Array(16), droppedMs: 500 });
        if (exit === 'failed') events.failed('wrong', undefined, tokens);
        else events.final('wrong', tokens);
        expect(sent.at(-1)).toMatchObject({ type: 'user.turn', outcome: 'cleared' });
        expect(sent.at(-1)).not.toHaveProperty('text');
        expect(counters.get('speech_clear_language')).toBe(1);
        worker.dispose();
    });

    it('snapshots languages and permits corrected final words after a rejected revision', () => {
        const { events, worker, counters, sent, languages } = setup(both);
        languages.push('en');
        events.partial('hello', [{ text: 'hello', language: 'en', confidence: 0 }]);
        expect(sent.at(-1)?.type).toBe('user.retracted');
        events.final('hello', [{ text: 'hello', language: 'en', confidence: 1 }]);
        expect(sent.at(-1)).toMatchObject({ type: 'user.turn', outcome: 'final', text: 'hello' });
        expect(counters.get('speech_cleared')).toBe(0);
        worker.dispose();
    });

    it('rejects malformed lists for either transport and any text in a retraction', () => {
        const path = { sessionId: 's', epoch: 1 };
        const person = { participantId: 'p', mode: 'talk' };
        for (const languages of [['en-US'], ['en', 'en'], ['en', 'ar', 'de', 'fr', 'es', 'it']]) {
            expect(checkMessage('fromBot', { type: 'lane.open', ...path, ...person, languages })).not.toBeNull();
            expect(checkMessage('fromBot', { type: 'room.people', ...path, people: [{ ...person, languages }] })).not.toBeNull();
        }
        expect(checkMessage('fromWorker', { type: 'user.retracted', ...path, ...person, turnId: 't', text: 'no' })).not.toBeNull();
        expect(checkMessage('fromWorker', { type: 'user.turn', ...path, ...person, turnId: 't', outcome: 'cleared', audioMs: 100, text: 'no' })).not.toBeNull();
    });
});
