import { describe, expect, it } from 'vitest';
import { Counters } from '../src/counters.ts';
import { FakeEars, type FakeUtterance } from '../src/recognizer.ts';
import { Recognition } from '../src/recognition.ts';
import type { WorkerToBot } from '../src/protocol.ts';
import type { OutgoingMessage } from '../src/session.ts';
import { checkMessage } from '../src/validate.ts';
import { sleep } from './harness.ts';

const FRAME = 20;
const loud = (): Int16Array => Int16Array.from({ length: 320 }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 16000)));
const quiet = (): Int16Array => new Int16Array(320);

interface Rig {
    ears: FakeEars;
    recognition: Recognition;
    sent: OutgoingMessage[];
    tapped: number[];
    speak(ms: number, who?: string, epoch?: number, droppedMs?: number): void;
    pause(ms: number, who?: string, epoch?: number): void;
    turns(): Extract<OutgoingMessage, { type: 'user.turn' }>[];
    partials(): string[];
}

function rig(script: (string | FakeUtterance)[], options: { maxUtteranceMs?: number; pauseMs?: number; idleMs?: number; onFinal?: (timing: { participantId: string; hearMs: number }) => void } = {}): Rig {
    const sent: OutgoingMessage[] = [];
    const tapped: number[] = [];
    const ears = new FakeEars(script);
    const recognition = new Recognition({
        factory: ears.factory,
        maxUtteranceMs: options.maxUtteranceMs ?? 180000,
        pauseMs: options.pauseMs ?? 400,
        idleMs: options.idleMs,
        counters: new Counters(),
        send: (message) => {
            sent.push(message);
            // Every message is checked against the schema, as the bridge does
            expect(checkMessage('fromWorker', { ...message, sessionId: 's' })).toBeNull();
        },
        next: (frame) => tapped.push(frame.pcm16k.length),
        onFinal: options.onFinal,
    });
    const feed = (pcm: () => Int16Array, ms: number, who: string, epoch: number, droppedMs = 0) => {
        for (let t = 0; t < ms; t += FRAME) recognition.sink({ participantId: who, epoch, pcm16k: pcm(), droppedMs: t === 0 ? droppedMs : 0 });
    };
    return {
        ears,
        recognition,
        sent,
        tapped,
        speak: (ms, who = 'p1', epoch = 1, droppedMs = 0) => feed(loud, ms, who, epoch, droppedMs),
        pause: (ms, who = 'p1', epoch = 1) => feed(quiet, ms, who, epoch),
        turns: () => sent.filter((m): m is Extract<WorkerToBot, { type: 'user.turn' }> => m.type === 'user.turn'),
        partials: () => sent.filter((m) => m.type === 'user.partial').map((m) => (m as { text: string }).text),
    };
}

describe('when a stretch of speech began', () => {
    const started = (r: Rig) => r.sent.filter((m) => m.type === 'user.speech_started') as Extract<OutgoingMessage, { type: 'user.speech_started' }>[];

    it('is counted from the first sound of the voice, however much later the stretch is announced', async () => {
        const r = rig(['yes']);
        // Too short to be called speech yet: nothing is announced
        r.speak(20);
        await sleep(150);
        r.speak(400);
        expect(started(r)).toHaveLength(1);
        expect(started(r)[0].startedMsAgo).toBeGreaterThanOrEqual(140);
        await sleep(100);
        r.pause(440);
        await sleep(50);
        expect(r.turns()).toHaveLength(1);
        expect(r.turns()[0].startedMsAgo).toBeGreaterThanOrEqual(240);
        expect(r.turns()[0].startedMsAgo).toBeLessThan(5000);
    });
});

describe('how long after they stop talking the words come through (#1865)', () => {
    it('says it once for a stretch that became the person\'s line, with the time since they stopped talking and no words', async () => {
        const timings: { participantId: string; hearMs: number }[] = [];
        const r = rig([{ text: 'hello there', finalDelayMs: 120 }], { onFinal: (timing) => timings.push(timing) });
        r.speak(400);
        r.pause(440);
        await sleep(200);
        expect(r.turns()).toMatchObject([{ outcome: 'final' }]);
        expect(timings).toHaveLength(1);
        expect(timings[0].participantId).toBe('p1');
        // At least the wait for the final words; frames are fed at once here, so the quiet itself costs no real time
        expect(timings[0].hearMs).toBeGreaterThanOrEqual(100);
        expect(timings[0].hearMs).toBeLessThan(2000);
        expect(Object.keys(timings[0]).sort()).toEqual(['hearMs', 'participantId']);
    });

    it('says nothing for a stretch that was lost or had nothing in it', () => {
        const timings: unknown[] = [];
        const lost = rig([{ text: 'one two three four', failAfterWords: 2 }], { onFinal: (timing) => timings.push(timing) });
        lost.speak(1500);
        const empty = rig([''], { onFinal: (timing) => timings.push(timing) });
        empty.speak(400);
        empty.pause(440);
        expect(lost.turns().map((t) => t.outcome)).toEqual(['lost']);
        expect(empty.turns().map((t) => t.outcome)).toEqual(['cleared']);
        expect(timings).toEqual([]);
    });
});

describe('a short noise is not someone speaking', () => {
    it('sends no speech_started for a click shorter than the barge-in, and only the cleared end', () => {
        const r = rig(['']);
        r.speak(40);
        r.pause(1200);
        expect(r.sent.some((m) => m.type === 'user.speech_started')).toBe(false);
        expect(r.turns()).toHaveLength(1);
        expect(r.turns()[0]).toMatchObject({ outcome: 'cleared' });
    });

    it('sends speech_started once the voiced audio reaches the barge-in', () => {
        const r = rig(['hello there']);
        r.speak(40);
        expect(r.sent.some((m) => m.type === 'user.speech_started')).toBe(false);
        r.speak(100);
        expect(r.sent.filter((m) => m.type === 'user.speech_started')).toHaveLength(1);
        r.speak(600);
        expect(r.sent.filter((m) => m.type === 'user.speech_started')).toHaveLength(1);
    });
});

describe('words while someone talks', () => {
    it('fills in as they speak, each replacing the one before, and ends with one final line after a pause', () => {
        const r = rig(['Actually which of them replied this week']);
        r.speak(900);
        expect(r.sent[0]).toMatchObject({ type: 'user.speech_started', participantId: 'p1', epoch: 1 });
        expect(r.partials()).toEqual(['Actually', 'Actually which', 'Actually which of']);
        expect(r.turns()).toEqual([]);
        r.speak(1200);
        expect(r.partials().at(-1)).toBe('Actually which of them replied this week');
        r.pause(400);
        expect(r.turns()).toHaveLength(1);
        expect(r.turns()[0]).toMatchObject({ outcome: 'final', text: 'Actually which of them replied this week', participantId: 'p1', epoch: 1 });
        // Words only reach the bot server; the same turn id ties it all together
        const ids = new Set(r.sent.map((m) => (m as { turnId?: string }).turnId));
        expect(ids.size).toBe(1);
    });

    it('does not repeat words that did not change', () => {
        const r = rig(['one two three']);
        r.speak(2000);
        const texts = r.partials();
        expect(new Set(texts).size).toBe(texts.length);
    });

    it('takes the next stretch as its own turn, with its own id', () => {
        const r = rig(['first words', 'second words']);
        r.speak(700);
        r.pause(400);
        r.speak(700);
        r.pause(400);
        expect(r.turns().map((t) => t.text)).toEqual(['first words', 'second words']);
        expect(new Set(r.turns().map((t) => t.turnId)).size).toBe(2);
    });

    it('keeps each person apart: one turn per speaker, never a mix', () => {
        const r = rig(['from the first', 'from the second']);
        r.speak(700, 'p1');
        r.speak(700, 'p2');
        r.pause(400, 'p1');
        r.pause(400, 'p2');
        expect(r.turns().map((t) => [t.participantId, t.text])).toEqual([
            ['p1', 'from the first'],
            ['p2', 'from the second'],
        ]);
    });

    it('is cleared when nothing was said', () => {
        const r = rig(['']);
        r.speak(300);
        r.pause(400);
        expect(r.turns()).toMatchObject([{ outcome: 'cleared' }]);
        expect(r.turns()[0].text).toBeUndefined();
    });

    it('waits for the recognizer when its final words are slow, and says nothing meanwhile', async () => {
        const r = rig([{ text: 'late words here', finalDelayMs: 30 }]);
        r.speak(1000);
        r.pause(400);
        expect(r.turns()).toEqual([]);
        await sleep(80);
        expect(r.turns()).toMatchObject([{ outcome: 'final', text: 'late words here' }]);
    });

    it('takes it as a pause when the audio simply stops (a sender that sends nothing while silent)', async () => {
        const r = rig(['one two three'], { idleMs: 60 });
        r.speak(1000);
        expect(r.turns()).toEqual([]);
        await sleep(150);
        expect(r.turns()).toMatchObject([{ outcome: 'final', text: 'one two three' }]);
        // And a stretch that goes on is not cut by the timer
        const s = rig(['one two three four five six'], { idleMs: 60 });
        for (let i = 0; i < 6; i++) {
            s.speak(300);
            await sleep(30);
        }
        expect(s.turns()).toEqual([]);
    });

    it('still passes every frame to the worker-wide tap', () => {
        const r = rig(['hi']);
        r.speak(100);
        expect(r.tapped).toHaveLength(5);
    });

    it('keeps no audio: the recognizer of a finished turn is closed and nothing is held for the next', () => {
        const r = rig(['hello there']);
        r.speak(700);
        r.pause(400);
        expect(r.ears.closed).toBe(1);
    });
});

describe('words that did not come through are only offered back', () => {
    it('stops at the limit with the words so far, never final, and takes nothing more until a pause', () => {
        const r = rig(['one two three four five six seven eight nine ten'], { maxUtteranceMs: 1700 });
        r.speak(3000);
        expect(r.turns()).toMatchObject([{ outcome: 'lost', reason: 'cap', text: 'one two three four five' }]);
        // Still talking: not taken as a new stretch
        expect(r.ears.started).toBe(1);
        r.pause(400);
        r.speak(300);
        expect(r.ears.started).toBe(2);
    });

    it('counts the audio of the limit in the person\'s speech, so the default of 180 s means three minutes of it', () => {
        const r = rig(['word'], { maxUtteranceMs: 180000 });
        r.speak(179000);
        expect(r.turns()).toEqual([]);
        r.speak(2000);
        expect(r.turns()).toMatchObject([{ outcome: 'lost', reason: 'cap' }]);
    });

    it('offers back the words when the connection drops mid-sentence, and a late final does nothing', async () => {
        const r = rig([{ text: 'Actually which of them replied', finalDelayMs: 30 }]);
        r.speak(900);
        r.recognition.interrupt('p1', 1, 'lost');
        expect(r.turns()).toMatchObject([{ outcome: 'lost', reason: 'path', text: 'Actually which of' }]);
        await sleep(60);
        expect(r.turns()).toHaveLength(1);
    });

    it('offers back the words of a stretch that already paused but had no final yet', async () => {
        const r = rig([{ text: 'Actually which of them replied', finalDelayMs: 200 }]);
        r.speak(900);
        r.pause(400);
        r.recognition.interrupt('p1', 1, 'lost');
        // The pause counted as audio too: what the recognizer had by then
        expect(r.turns()).toMatchObject([{ outcome: 'lost', text: 'Actually which of them' }]);
        await sleep(240);
        expect(r.turns()).toHaveLength(1);
    });

    it('offers back the words when the recognizer gives up, and waits for a pause before listening again', () => {
        const r = rig([{ text: 'one two three four five', failAfterWords: 2 }, 'six seven']);
        r.speak(1500);
        expect(r.turns()).toMatchObject([{ outcome: 'lost', reason: 'provider', text: 'one two' }]);
        expect(r.ears.started).toBe(1);
        r.pause(400);
        r.speak(700);
        r.pause(400);
        expect(r.turns().map((t) => t.outcome)).toEqual(['lost', 'final']);
    });

    it('does not trust words from audio with a hole in it', () => {
        const r = rig(['one two three four']);
        r.speak(300);
        r.speak(20, 'p1', 1, 500);
        r.speak(700);
        r.pause(400);
        expect(r.turns()).toMatchObject([{ outcome: 'lost', reason: 'gap', text: 'one two three four' }]);
    });

    it('lets a small loss of packets go', () => {
        const r = rig(['one two three four']);
        r.speak(300);
        r.speak(20, 'p1', 1, 60);
        r.speak(700);
        r.pause(400);
        expect(r.turns()).toMatchObject([{ outcome: 'final' }]);
    });

    it('offers back what was said on an older path when a newer one starts, and the old path is heard no more', () => {
        const r = rig(['one two three four', 'five six']);
        r.speak(900, 'p1', 1);
        r.speak(300, 'p1', 2);
        expect(r.turns()).toMatchObject([{ outcome: 'lost', reason: 'path', epoch: 1, text: 'one two three' }]);
        // Late audio from the old path is dropped
        const before = r.sent.length;
        r.speak(400, 'p1', 1);
        expect(r.sent).toHaveLength(before);
        r.pause(400, 'p1', 2);
        expect(r.turns().at(-1)).toMatchObject({ outcome: 'final', epoch: 2, text: 'five six' });
    });

    it('offers back the words of everyone on a room that closes, and of everyone when voice stops', () => {
        const r = rig(['one two three', 'four five six']);
        r.speak(700, 'p1', 7);
        r.speak(700, 'p2', 7);
        r.recognition.interruptEpoch(7, 'lost');
        expect(r.turns().map((t) => [t.participantId, t.text, t.reason])).toEqual([
            ['p1', 'one two', 'path'],
            ['p2', 'four five', 'path'],
        ]);

        const s = rig(['one two three']);
        s.speak(700);
        s.recognition.interruptAll('lost', 'stopped');
        expect(s.turns()).toMatchObject([{ outcome: 'lost', reason: 'stopped', text: 'one two' }]);
    });
});

describe('words nobody asked to keep', () => {
    it('go nowhere, not even back to the person, when they are no longer heard on purpose', () => {
        const r = rig(['one two three']);
        r.speak(700);
        r.recognition.forget(() => false);
        expect(r.turns()).toMatchObject([{ outcome: 'cleared' }]);
        expect(r.turns()[0].text).toBeUndefined();
    });

    it('leave people who are still heard alone', () => {
        const r = rig(['one two three', 'four five']);
        r.speak(700, 'p1');
        r.speak(700, 'p2');
        r.recognition.forget((id) => id === 'p1');
        expect(r.turns().map((t) => [t.participantId, t.outcome])).toEqual([['p2', 'cleared']]);
    });

    it('say nothing at all once the session is over', () => {
        const r = rig(['one two three']);
        r.speak(700);
        r.recognition.dispose();
        const before = r.sent.length;
        r.speak(400);
        expect(r.sent).toHaveLength(before);
        expect(r.ears.closed).toBe(1);
    });

    it('report the audio of a stretch still open when the session ends, as cleared, so what the provider took is still booked', () => {
        const r = rig(['one two three']);
        r.speak(700);
        expect(r.turns()).toHaveLength(0);
        r.recognition.dispose();
        expect(r.turns()).toMatchObject([{ outcome: 'cleared', audioMs: expect.any(Number) }]);
        expect(r.turns()[0].audioMs).toBeGreaterThanOrEqual(600);
        expect(r.turns()[0].text).toBeUndefined();
        // Once, and not again for the same stretch
        r.recognition.dispose();
        expect(r.turns()).toHaveLength(1);
    });
});

describe("a provider that hears the end of speech itself (#1847)", () => {
    /** A recognizer that hears "hello there", ends the stretch when told, and waits `pauseMs` of quiet otherwise. */
    function endpointing(pauseMs: number) {
        const sent: OutgoingMessage[] = [];
        const said: { endpoint?: () => void } = {};
        let finished = 0;
        const recognition = new Recognition({
            factory: (events) => {
                said.endpoint = events.endpoint;
                return {
                    pauseMs,
                    push: () => events.partial('hello there'),
                    finish: () => {
                        finished++;
                        events.final('hello there');
                    },
                    close: () => undefined,
                };
            },
            maxUtteranceMs: 180000,
            pauseMs: 400,
            counters: new Counters(),
            send: (message) => sent.push(message),
        });
        const feed = (pcm: () => Int16Array, ms: number) => {
            for (let t = 0; t < ms; t += FRAME) recognition.sink({ participantId: 'p1', epoch: 1, pcm16k: pcm(), droppedMs: 0 });
        };
        return {
            said,
            finished: () => finished,
            speak: (ms: number) => feed(loud, ms),
            pause: (ms: number) => feed(quiet, ms),
            turns: () => sent.filter((m) => m.type === 'user.turn'),
            dispose: () => recognition.dispose(),
        };
    }

    it('ends the stretch as soon as the provider says the person finished, before any long quiet', () => {
        const r = endpointing(1800);
        r.speak(400);
        r.pause(100);
        expect(r.turns()).toHaveLength(0);
        r.said.endpoint?.();
        expect(r.finished()).toBe(1);
        expect(r.turns()).toEqual([expect.objectContaining({ outcome: 'final', text: 'hello there' })]);
        // Said again for a stretch that is over: nothing more
        r.said.endpoint?.();
        expect(r.finished()).toBe(1);
        r.dispose();
    });

    it("waits through a pause longer than the worker's own while the provider has not said so, then ends on quiet as a fallback", () => {
        const r = endpointing(1000);
        r.speak(400);
        r.pause(600);
        expect(r.turns()).toHaveLength(0);
        r.pause(400);
        expect(r.turns()).toEqual([expect.objectContaining({ outcome: 'final' })]);
        r.dispose();
    });

    it("also waits that long when the audio simply stops (a sender that sends nothing while silent), not the worker's own shorter wait (#1866)", async () => {
        const r = endpointing(900);
        r.speak(400);
        // No more audio at all: past the worker's own wait (400 ms), before the provider's (900 ms)
        await sleep(600);
        expect(r.turns()).toHaveLength(0);
        await sleep(500);
        expect(r.turns()).toEqual([expect.objectContaining({ outcome: 'final' })]);
        r.dispose();
    });
});
