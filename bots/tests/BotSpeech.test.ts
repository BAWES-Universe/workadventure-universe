/**
 * What a voice bot says out loud, and when (#1665): only a reply that is finished and checked, once, never over a
 * person who is talking, and never the claim a retry replaced.
 */
import { describe, expect, it, vi } from 'vitest';
import { BotSpeech, type SpeechVoice, type TurnDecision } from '../voice/BotSpeech';
import { DEFAULT_REPLY_LIMITS } from '../voice/settings';
import { SPOKEN_PHRASES } from '../voice/SpokenText';

const SPACE = 'proximity-1';
const reply = (n: number, player = 7) => `bot-b1-player-${player}-0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;

function setup(options: { audience?: boolean; limits?: Partial<typeof DEFAULT_REPLY_LIMITS> } = {}) {
    let clock = 1000;
    const said: { segmentId: string; text: string; maxMs?: number; onlyFor?: string }[] = [];
    const state = { audience: options.audience ?? true, speaking: false, spokenToAt: 0, sayWorks: true, connected: undefined as string[] | undefined, shared: false };
    const voice: SpeechVoice = {
        say: (_space, segmentId, text, maxMs, onlyFor) => {
            if (!state.sayWorks) return false;
            said.push({ segmentId, text, maxMs, ...(onlyFor !== undefined ? { onlyFor } : {}) });
            return true;
        },
        // `connected`: whose audio is connected, when a test says; otherwise anyone's is (or nobody's)
        hasAudience: (_space, onlyFor) => (state.connected ? (onlyFor === undefined ? state.connected.length > 0 : state.connected.includes(onlyFor)) : state.audience),
        sharedWith: () => state.shared,
        someoneSpeaking: () => state.speaking,
        lastSpokenToAt: () => state.spokenToAt,
    };
    const speech = new BotSpeech(voice, { ...DEFAULT_REPLY_LIMITS, ...options.limits }, () => clock);
    return { speech, voice, said, state, tick: (ms: number) => (clock += ms), now: () => clock };
}

describe('a finished reply', () => {
    it('is said as it was written, for at most the time the settings allow', () => {
        const t = setup();
        expect(t.speech.final(SPACE, reply(1), 'Hi! What should we build?')).toBe('spoken');
        expect(t.said).toEqual([{ segmentId: 's1', text: 'Hi! What should we build?', maxMs: 60000 }]);
    });

    it('is shortened to the characters the settings allow, with the full text left to the chat', () => {
        const t = setup({ limits: { maxChars: 80, maxSeconds: 20 } });
        t.speech.final(SPACE, reply(1), 'First thing to say. '.repeat(20));
        expect(t.said[0].text.length).toBeLessThanOrEqual(80);
        expect(t.said[0].text.endsWith(SPOKEN_PHRASES.rest)).toBe(true);
        expect(t.said[0].maxMs).toBe(20000);
    });

    it('says a short line for a table and code, and nothing for a reply with nothing to say', () => {
        const t = setup();
        t.speech.final(SPACE, reply(1), '| a | b |\n| --- | --- |\n| 1 | 2 |');
        expect(t.said[0].text).toBe(SPOKEN_PHRASES.table);
        expect(t.speech.final(SPACE, reply(2), '   ')).toBe('unsaid');
        expect(t.said).toHaveLength(1);
    });

    it('is said once, however many times it is finished', () => {
        const t = setup();
        t.speech.final(SPACE, reply(1), 'Hello there.');
        expect(t.speech.final(SPACE, reply(1), 'Hello there.')).toBe('again');
        expect(t.said).toHaveLength(1);
    });
});

describe('only what has been checked', () => {
    it('is not said while a tool round or a retry is under way for that person, and is again once checked', () => {
        const t = setup();
        t.speech.hold(SPACE, 7);
        expect(t.speech.final(SPACE, reply(1), "I'll make that now.")).toBe('held');
        // Someone else's reply is not held back by it
        expect(t.speech.final(SPACE, reply(2, 8), 'Hello Sam.')).toBe('spoken');
        t.speech.release(SPACE, 7);
        expect(t.speech.final(SPACE, reply(3), 'Made it. It is in the chat.')).toBe('spoken');
        expect(t.said.map((s) => s.text)).toEqual(['Hello Sam.', 'Made it. It is in the chat.']);
    });

    it('says only the line that nothing was saved when a reply carries it, never the claim before it', () => {
        const t = setup();
        t.speech.final(SPACE, reply(1), 'Rebuilt it, v2 has the charts.\n\nNo new version was saved.');
        expect(t.said.map((s) => s.text)).toEqual(['No new version was saved.']);
    });

    it('lets a greeting, which has no turn to hold it, through', () => {
        const t = setup();
        t.speech.hold(SPACE, 7);
        expect(t.speech.final(SPACE, '4f0d6c1e-greeting-uuid', 'Welcome!')).toBe('spoken');
    });

    it('forgets what was held when the bot leaves the space', () => {
        const t = setup();
        t.speech.hold(SPACE, 7);
        t.speech.spaceLeft(SPACE);
        expect(t.speech.final(SPACE, reply(1), 'Back again.')).toBe('spoken');
    });
});

describe('a person talking wins', () => {
    it('is not talked over: a reply finished while they speak is not said, now or later', () => {
        const t = setup();
        t.state.speaking = true;
        expect(t.speech.final(SPACE, reply(1), 'Let me tell you.')).toBe('overtaken');
        t.state.speaking = false;
        expect(t.speech.final(SPACE, reply(1), 'Let me tell you.')).toBe('again');
        expect(t.said).toEqual([]);
    });

    it('drops a reply that was begun before they started to talk, but not one begun after', () => {
        const t = setup();
        t.speech.begin(reply(1));
        t.tick(500);
        t.state.spokenToAt = t.now();
        t.tick(500);
        expect(t.speech.final(SPACE, reply(1), 'My answer.')).toBe('overtaken');
        t.speech.begin(reply(2));
        t.tick(100);
        expect(t.speech.final(SPACE, reply(2), 'My next answer.')).toBe('spoken');
        expect(t.said.map((s) => s.text)).toEqual(['My next answer.']);
    });
});

describe('a greeting finished before anyone is connected', () => {
    it('waits for the first audio and is said once, however often audio connects after that', () => {
        const t = setup({ audience: false });
        expect(t.speech.final(SPACE, 'greeting-1', 'Welcome!')).toBe('waiting');
        expect(t.said).toEqual([]);
        t.state.audience = true;
        t.tick(2000);
        t.speech.audience(SPACE);
        expect(t.said.map((s) => s.text)).toEqual(['Welcome!']);
        // The worker restarts, or the person connects again: nothing is greeted twice
        t.speech.audience(SPACE);
        t.speech.audience(SPACE);
        expect(t.speech.final(SPACE, 'greeting-1', 'Welcome!')).toBe('again');
        expect(t.said).toHaveLength(1);
    });

    it('is dropped when the audio takes too long, so an old reply is not said out of the blue', () => {
        const t = setup({ audience: false });
        t.speech.final(SPACE, 'greeting-1', 'Welcome!');
        t.tick(DEFAULT_REPLY_LIMITS.greetingWaitSeconds * 1000 + 1);
        t.state.audience = true;
        t.speech.audience(SPACE);
        expect(t.said).toEqual([]);
    });

    it('waits as long as the setting says', () => {
        const t = setup({ audience: false, limits: { greetingWaitSeconds: 40 } });
        t.speech.final(SPACE, 'greeting-1', 'Welcome!');
        t.tick(30000);
        t.state.audience = true;
        t.speech.audience(SPACE);
        expect(t.said.map((s) => s.text)).toEqual(['Welcome!']);
    });

    it('is dropped when they have begun to talk by then, and when the bot has left', () => {
        const t = setup({ audience: false });
        t.speech.final(SPACE, 'greeting-1', 'Welcome!');
        t.state.speaking = true;
        t.speech.audience(SPACE);
        expect(t.said).toEqual([]);
        t.speech.final(SPACE, 'greeting-2', 'Hello again!');
        t.speech.spaceLeft(SPACE);
        t.state.speaking = false;
        t.speech.audience(SPACE);
        expect(t.said).toEqual([]);
    });
});

describe('a voice that was cut short', () => {
    it('names the reply, only in its own space', () => {
        const t = setup();
        t.speech.final(SPACE, reply(1), 'A long answer.');
        expect(t.speech.stopped(SPACE, 's1')).toBe(reply(1));
        expect(t.speech.stopped('elsewhere', 's1')).toBeUndefined();
        expect(t.speech.stopped(SPACE, 's9')).toBeUndefined();
    });
});

describe('a bot whose voice Orbit decides', () => {
    function withOrbit(decision: () => Promise<import('../voice/BotSpeech').TurnDecision>) {
        const t = setup();
        const asked: string[] = [];
        const voice: SpeechVoice = {
            say: (_space, segmentId, text, maxMs) => (t.said.push({ segmentId, text, maxMs }), true),
            hasAudience: () => true,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            beforeSpeaking: async (space) => (asked.push(space), decision()),
        };
        return { ...t, asked, speech: new BotSpeech(voice, DEFAULT_REPLY_LIMITS, t.now) };
    }
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    it('asks just before a reply is said, and says it when told to', async () => {
        const t = withOrbit(async () => ({ action: 'speak', limits: { maxChars: 30, maxSeconds: 5 } }));
        expect(t.speech.final(SPACE, reply(1), 'A reply that is longer than thirty characters, so it is cut.')).toBe('checking');
        expect(t.said).toEqual([]);
        await flush();
        expect(t.asked).toEqual([SPACE]);
        expect(t.said).toHaveLength(1);
        expect(t.said[0].text.length).toBeLessThanOrEqual(30);
        expect(t.said[0].maxMs).toBe(5000);
    });

    it('does not say a reply twice while Orbit is being asked', async () => {
        const t = withOrbit(async () => ({ action: 'speak' }));
        t.speech.final(SPACE, reply(1), 'Hello.');
        expect(t.speech.final(SPACE, reply(1), 'Hello.')).toBe('again');
        await flush();
        expect(t.said).toHaveLength(1);
    });

    it('leaves a reply in the chat when told to answer in text, or when Orbit cannot be asked', async () => {
        const text = withOrbit(async () => ({ action: 'text' }));
        text.speech.final(SPACE, reply(1), 'Hello.');
        const down = withOrbit(async () => {
            throw new Error('down');
        });
        down.speech.final(SPACE, reply(1), 'Hello.');
        await flush();
        expect(text.said).toEqual([]);
        expect(down.said).toEqual([]);
        // The same reply finished again is not said either
        expect(text.speech.final(SPACE, reply(1), 'Hello.')).toBe('again');
    });

    it('keeps a reply for when the audio is back, like a greeting, when told to wait', async () => {
        let action: 'wait' | 'speak' = 'wait';
        const t = withOrbit(async () => ({ action }));
        t.speech.final(SPACE, reply(1), 'Welcome back.');
        await flush();
        expect(t.said).toEqual([]);
        action = 'speak';
        t.speech.audience(SPACE);
        await flush();
        expect(t.said.map((s) => s.text)).toEqual(['Welcome back.']);
    });
});

describe('a reply that will not be spoken after all', () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    function track(options: { audience?: boolean; decision?: () => Promise<import('../voice/BotSpeech').TurnDecision>; sayWorks?: boolean; throws?: boolean } = {}) {
        let clock = 1000;
        const state = { audience: options.audience ?? true, speaking: false, spokenToAt: 0 };
        const given: string[] = [];
        const said: string[] = [];
        const voice: SpeechVoice = {
            say: (_space, _segment, text) => (options.sayWorks === false ? false : (said.push(text), true)),
            hasAudience: () => state.audience,
            someoneSpeaking: () => state.speaking,
            lastSpokenToAt: () => state.spokenToAt,
            beforeSpeaking: async () => (options.decision ? options.decision() : { action: 'speak' }),
            unspoken: (_space, turn) => {
                given.push(turn.turnId);
                if (options.throws) throw new Error('boom');
            },
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => clock);
        return { speech, state, given, said, tick: (ms: number) => (clock += ms) };
    }

    it('is not let go when it was spoken', async () => {
        const t = track();
        t.speech.final(SPACE, reply(1), 'Hello.');
        await flush();
        expect(t.said).toEqual(['Hello.']);
        expect(t.given).toEqual([]);
    });

    it('is let go when a person started talking while Orbit was being asked', async () => {
        const t = track({
            decision: async () => {
                t.state.speaking = true;
                return { action: 'speak' };
            },
        });
        t.speech.final(SPACE, reply(1), 'Hello.');
        await flush();
        expect(t.said).toEqual([]);
        expect(t.given).toEqual([reply(1)]);
    });

    it('is let go when told to stay in text, or when the answer fails (a bubble that went away after it was counted)', async () => {
        const text = track({ decision: async () => ({ action: 'text' }) });
        text.speech.final(SPACE, reply(1), 'Hello.');
        const failed = track({ decision: async () => Promise.reject(new Error('gone')) });
        failed.speech.final(SPACE, reply(2), 'Hello.');
        await flush();
        expect(text.given).toEqual([reply(1)]);
        expect(failed.given).toEqual([reply(2)]);
    });

    it('is let go when the voice cannot say it', async () => {
        const t = track({ sayWorks: false });
        t.speech.final(SPACE, reply(1), 'Hello.');
        await flush();
        expect(t.given).toEqual([reply(1)]);
    });

    it('is let go when it waited for an audience too long, or when someone was talking by the time it came', async () => {
        const late = track({ audience: false });
        late.speech.final(SPACE, reply(1), 'Welcome.');
        late.tick(DEFAULT_REPLY_LIMITS.greetingWaitSeconds * 1000 + 1);
        late.state.audience = true;
        late.speech.audience(SPACE);
        expect(late.said).toEqual([]);
        expect(late.given).toEqual([reply(1)]);

        const busy = track({ audience: false });
        busy.speech.final(SPACE, reply(2), 'Welcome.');
        busy.state.speaking = true;
        busy.speech.audience(SPACE);
        expect(busy.given).toEqual([reply(2)]);
    });

    it('is let go by itself when nobody ever comes to hear it', () => {
        vi.useFakeTimers();
        try {
            const t = track({ audience: false });
            t.speech.final(SPACE, reply(1), 'Welcome.');
            vi.advanceTimersByTime(DEFAULT_REPLY_LIMITS.greetingWaitSeconds * 1000 - 1);
            expect(t.given).toEqual([]);
            vi.advanceTimersByTime(2);
            expect(t.given).toEqual([reply(1)]);
            // And it is not let go a second time
            t.speech.spaceLeft(SPACE);
            expect(t.given).toEqual([reply(1)]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('is not let go when the audience came in time and it was spoken', () => {
        vi.useFakeTimers();
        try {
            const t = track({ audience: false, decision: undefined });
            t.speech.final(SPACE, reply(1), 'Welcome.');
            t.state.audience = true;
            t.speech.audience(SPACE);
            vi.advanceTimersByTime(60_000);
            expect(t.given).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('is let go when a newer one takes its place, when the space is left, and when the bot stops', () => {
        const t = track({ audience: false });
        t.speech.final(SPACE, reply(1), 'First.');
        t.speech.final(SPACE, reply(2), 'Second.');
        expect(t.given).toEqual([reply(1)]);
        t.speech.spaceLeft(SPACE);
        expect(t.given).toEqual([reply(1), reply(2)]);
        t.speech.final('other', reply(3), 'Third.');
        t.speech.shutdown();
        expect(t.given).toEqual([reply(1), reply(2), reply(3)]);
    });

    it('is let go when the worker ended its segment without any of it heard, and only then', async () => {
        const t = track();
        t.speech.final(SPACE, reply(1), 'One.');
        t.speech.final(SPACE, reply(2), 'Two.');
        await flush();
        t.speech.unplayed('elsewhere', 's1');
        t.speech.unplayed(SPACE, 's9');
        expect(t.given).toEqual([]);
        t.speech.unplayed(SPACE, 's1');
        t.speech.unplayed(SPACE, 's1');
        expect(t.given).toEqual([reply(1)]);
    });

    it('is let go when its session ends before any of it began to play, and kept when some was heard', async () => {
        const t = track();
        t.speech.final(SPACE, reply(1), 'One.');
        await flush();
        t.speech.final(SPACE, reply(2), 'Two.');
        await flush();
        t.speech.heard(SPACE, 's2');
        t.speech.heard('elsewhere', 's1');
        t.speech.sessionEnded('elsewhere');
        expect(t.given).toEqual([]);
        t.speech.sessionEnded(SPACE);
        expect(t.given).toEqual([reply(1)]);
        // Once is enough
        t.speech.sessionEnded(SPACE);
        expect(t.given).toEqual([reply(1)]);
    });

    it('never gets in the way when giving it back throws', async () => {
        const t = track({ sayWorks: false, throws: true });
        expect(() => t.speech.final(SPACE, reply(1), 'Hello.')).not.toThrow();
        await flush();
        expect(t.given).toEqual([reply(1)]);
    });
});

describe('two voice bots in one bubble (#1670)', () => {
    function crowdedSetup() {
        const retracted: string[] = [];
        const said: string[] = [];
        const state = { crowded: false };
        const voice: SpeechVoice = {
            say: (_space, _id, text) => (said.push(text), true),
            hasAudience: () => true,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            crowded: () => state.crowded,
            retract: (_space, segmentId) => void retracted.push(segmentId),
        };
        return { speech: new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000), said, retracted, state };
    }

    it('keeps a reply in the chat while another voice bot is here, and never says it later', () => {
        const t = crowdedSetup();
        t.state.crowded = true;
        expect(t.speech.final(SPACE, reply(1), 'Noted.')).toBe('unsaid');
        t.state.crowded = false;
        expect(t.speech.final(SPACE, reply(1), 'Noted.')).toBe('again');
        expect(t.said).toEqual([]);
        expect(t.speech.final(SPACE, reply(2), 'Next one.')).toBe('spoken');
        expect(t.said).toEqual(['Next one.']);
    });

    it('takes back what is still playing, and only that, when a second voice bot arrives', () => {
        const t = crowdedSetup();
        t.speech.final(SPACE, reply(1), 'First.');
        t.speech.final(SPACE, reply(2), 'Second.');
        t.speech.final('other-space', reply(3), 'Elsewhere.');
        t.speech.played('s1');
        t.speech.crowded(SPACE);
        expect(t.retracted).toEqual(['s2']);
    });

    it('drops a greeting that was waiting for someone to connect', () => {
        const t = crowdedSetup();
        let audience = false;
        const voice: SpeechVoice = { say: () => true, hasAudience: () => audience, someoneSpeaking: () => false, lastSpokenToAt: () => 0, crowded: () => t.state.crowded };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        expect(speech.final(SPACE, reply(1), 'Welcome!')).toBe('waiting');
        speech.crowded(SPACE);
        audience = true;
        speech.audience(SPACE);
        expect(speech.final(SPACE, reply(1), 'Welcome!')).toBe('again');
    });

    it('gives back what was counted for a greeting dropped because a second voice bot arrived', () => {
        const given: string[] = [];
        const voice: SpeechVoice = {
            say: () => true,
            hasAudience: () => false,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            unspoken: (_space, turn) => void given.push(turn.turnId),
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        speech.final(SPACE, reply(1), 'Welcome!');
        speech.crowded(SPACE);
        expect(given).toEqual([reply(1)]);
    });

    it('gives back a reply that was counted and then reaches the voice while a second voice bot is here', () => {
        const given: string[] = [];
        let crowded = false;
        let audience = false;
        const voice: SpeechVoice = {
            say: () => true,
            hasAudience: () => audience,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            crowded: () => crowded,
            unspoken: (_space, turn) => void given.push(turn.turnId),
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        speech.final(SPACE, reply(1), 'Welcome!');
        crowded = true;
        audience = true;
        speech.audience(SPACE);
        expect(given).toEqual([reply(1)]);
    });

    it('does not say a reply that was waiting for its turn once a second voice bot is here', () => {
        const t = crowdedSetup();
        let audience = false;
        const said: string[] = [];
        const voice: SpeechVoice = { say: (_s, _i, text) => (said.push(text), true), hasAudience: () => audience, someoneSpeaking: () => false, lastSpokenToAt: () => 0, crowded: () => t.state.crowded };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        speech.final(SPACE, reply(1), 'Welcome!');
        t.state.crowded = true;
        audience = true;
        speech.audience(SPACE);
        expect(said).toEqual([]);
    });
});

describe('the person a spoken reply is for (#1220)', () => {
    it('is being spoken to until the audio is over, and their follow-up window starts then', () => {
        const t = setup();
        const over: [string, number][] = [];
        t.speech.onOver = (space, person) => over.push([space, person]);
        t.speech.final(SPACE, reply(1, 7), 'A long answer.');
        expect(t.speech.isSpeakingTo(7)).toBe(true);
        expect(t.speech.isSpeakingTo(8)).toBe(false);
        expect(over).toEqual([]);

        t.speech.played('s1');
        expect(t.speech.isSpeakingTo(7)).toBe(false);
        expect(over).toEqual([[SPACE, 7]]);
        // A segment that is not ours changes nothing
        t.speech.played('s9');
        expect(over).toHaveLength(1);
    });

    it('is no longer being spoken to once the audio session ends mid-playback, and only for that bubble', () => {
        const t = setup();
        t.speech.final(SPACE, reply(1, 7), 'A long answer.');
        t.speech.heard(SPACE, 's1');
        expect(t.speech.isSpeakingTo(7)).toBe(true);
        t.speech.sessionEnded('elsewhere');
        expect(t.speech.isSpeakingTo(7)).toBe(true);
        t.speech.sessionEnded(SPACE);
        expect(t.speech.isSpeakingTo(7)).toBe(false);
    });
});

describe('a person who says they are done (#1670)', () => {
    function withRetract() {
        const retracted: string[] = [];
        const t = setup();
        const voice: SpeechVoice = {
            say: (_space, segmentId, text, maxMs) => (t.said.push({ segmentId, text, maxMs }), true),
            hasAudience: () => true,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            retract: (_space, segmentId) => void retracted.push(segmentId),
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, t.now);
        const over: number[] = [];
        speech.onOver = (_space, person) => void over.push(person);
        return { speech, said: t.said, retracted, over };
    }

    it('stops what is playing for them, and its end does not open their window again', () => {
        const t = withRetract();
        t.speech.final(SPACE, reply(1, 7), 'Here is my answer to Khalid.');
        t.speech.endFor(SPACE, 7);
        expect(t.retracted).toEqual(['s1']);
        expect(t.speech.isSpeakingTo(7)).toBe(false);
        t.speech.played('s1');
        expect(t.over).toEqual([]);
    });

    it('leaves what is playing for someone else alone', () => {
        const t = withRetract();
        t.speech.final(SPACE, reply(1, 7), 'To Khalid.');
        t.speech.final(SPACE, reply(2, 8), 'To Sara.');
        t.speech.endFor(SPACE, 7);
        expect(t.retracted).toEqual(['s1']);
        expect(t.speech.isSpeakingTo(8)).toBe(true);
        t.speech.played('s2');
        expect(t.over).toEqual([8]);
    });
});

describe('Stop speaking (round 8)', () => {
    function speakingSetup() {
        const retracted: string[] = [];
        const said: string[] = [];
        const voice: SpeechVoice = {
            say: (_space, segmentId) => {
                said.push(segmentId);
                return true;
            },
            hasAudience: () => true,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            retract: (_space, segmentId) => void retracted.push(segmentId),
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        const events: [string, boolean][] = [];
        speech.onSpeaking = (_space, responseId, speaking) => void events.push([responseId, speaking]);
        const over = vi.fn();
        speech.onOver = over;
        return { speech, retracted, said, events, over };
    }

    it('says a reply is being heard once, from the first sound until its audio is over', () => {
        const t = speakingSetup();
        t.speech.final(SPACE, reply(1), 'A long answer.');
        expect(t.events).toEqual([]);
        t.speech.heard(SPACE, 's1');
        t.speech.heard(SPACE, 's1');
        expect(t.events).toEqual([[reply(1), true]]);
        t.speech.played('s1');
        t.speech.played('s1');
        expect(t.events).toEqual([
            [reply(1), true],
            [reply(1), false],
        ]);
    });

    it('never says a reply that was not heard is speaking, and ends it however the audio goes away', () => {
        const t = speakingSetup();
        t.speech.final(SPACE, reply(1), 'Never heard.');
        t.speech.played('s1');
        expect(t.events).toEqual([]);
        t.speech.final(SPACE, reply(2), 'Heard, then the session ended.');
        t.speech.heard(SPACE, 's2');
        t.speech.sessionEnded(SPACE);
        t.speech.final(SPACE, reply(3), 'Heard, then a second bot came.');
        t.speech.heard(SPACE, 's3');
        t.speech.crowded(SPACE);
        t.speech.final(SPACE, reply(4, 8), 'Heard, then they said they are done.');
        t.speech.heard(SPACE, 's4');
        t.speech.endFor(SPACE, 8);
        expect(t.events).toEqual([
            [reply(2), true],
            [reply(2), false],
            [reply(3), true],
            [reply(3), false],
            [reply(4, 8), true],
            [reply(4, 8), false],
        ]);
    });

    it('stops only that reply in that space, and only one being heard counts as stopped', () => {
        const t = speakingSetup();
        t.speech.final(SPACE, reply(1), 'Playing now.');
        t.speech.heard(SPACE, 's1');
        expect(t.speech.stopReply('elsewhere', reply(1))).toBe(false);
        expect(t.speech.stopReply(SPACE, reply(2))).toBe(false);
        expect(t.retracted).toEqual([]);
        expect(t.speech.stopReply(SPACE, reply(1))).toBe(true);
        expect(t.retracted).toEqual(['s1']);
        expect(t.events).toEqual([
            [reply(1), true],
            [reply(1), false],
        ]);
        // The worker's report of the end says nothing more, and a second tap does nothing
        t.speech.played('s1');
        expect(t.events).toHaveLength(2);
        expect(t.speech.stopReply(SPACE, reply(1))).toBe(false);
        expect(t.speech.isSpeakingTo(7)).toBe(false);
        // A tap to stop it is not a reply having been said: no follow-up window opens from its end
        expect(t.over).not.toHaveBeenCalled();
    });

    it('gives back a reply stopped before any of it was heard', () => {
        const unspoken = vi.fn();
        const voice: SpeechVoice = {
            say: () => true,
            hasAudience: () => true,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            retract: () => undefined,
            unspoken,
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        speech.final(SPACE, reply(1), 'Queued.');
        expect(speech.stopReply(SPACE, reply(1))).toBe(false);
        expect(unspoken).toHaveBeenCalledWith(SPACE, { turnId: reply(1), playerId: 7 });
        // The worker's report that nothing played gives back nothing twice
        speech.unplayed(SPACE, 's1');
        expect(unspoken).toHaveBeenCalledTimes(1);
    });
});

const KHALID = 'room_7';

describe('a reply written for one person alone (#1993)', () => {
    it('is handed to the voice with that person on it, so its audio reaches nobody else', () => {
        const t = setup();
        expect(t.speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('spoken');
        expect(t.said).toEqual([{ segmentId: 's1', text: 'Your interview is at 10.', maxMs: 60000, onlyFor: KHALID }]);
        // A reply for everyone carries nobody
        t.speech.final(SPACE, reply(2), 'The demo is on Sunday.');
        expect(t.said[1]).toEqual({ segmentId: 's2', text: 'The demo is on Sunday.', maxMs: 60000 });
    });

    it('waits for that person\'s audio, not anyone\'s, and is said to them once it connects', () => {
        const t = setup();
        t.state.connected = ['room_9'];
        expect(t.speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('waiting');
        // Someone else's audio connecting is not what it waits for
        t.speech.audience(SPACE);
        expect(t.said).toEqual([]);

        t.state.connected = ['room_9', KHALID];
        t.speech.audience(SPACE);
        expect(t.said).toEqual([{ segmentId: 's1', text: 'Your interview is at 10.', maxMs: 60000, onlyFor: KHALID }]);
    });

    it('is not said when others would hear it: it is given back, and its person is told why', () => {
        const unspoken = vi.fn();
        const t = setup();
        const keptQuiet: string[] = [];
        t.speech.onKeptQuiet = (_space, responseId) => void keptQuiet.push(responseId);
        (t.speech as unknown as { voice: SpeechVoice }).voice.unspoken = unspoken;
        t.state.shared = true;

        expect(t.speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('unsaid');
        expect(t.said).toEqual([]);
        expect(keptQuiet).toEqual([reply(1)]);
        expect(unspoken).toHaveBeenCalledWith(SPACE, { turnId: reply(1), playerId: 7 });
        // Not said later either, when the others have gone
        t.state.shared = false;
        expect(t.speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('again');
        expect(t.said).toEqual([]);

        // A reply for everyone is said as usual while others are there
        t.state.shared = true;
        expect(t.speech.final(SPACE, reply(2), 'The demo is on Sunday.')).toBe('spoken');
        expect(keptQuiet).toEqual([reply(1)]);
    });

    it('is decided when it is said, not when it was written: someone who came and went meanwhile changes nothing', () => {
        const t = setup({ audience: false });
        t.state.shared = true;
        expect(t.speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('waiting');
        t.state.shared = false;
        t.state.audience = true;
        t.speech.audience(SPACE);
        expect(t.said).toEqual([{ segmentId: 's1', text: 'Your interview is at 10.', maxMs: 60000, onlyFor: KHALID }]);
    });

    it('keeps its person through a question to Orbit, and through a wait for new voice settings', async () => {
        const decisions: TurnDecision[] = [{ action: 'wait' }, { action: 'speak' }];
        const said: unknown[][] = [];
        const voice: SpeechVoice = {
            say: (...args) => {
                said.push(args);
                return true;
            },
            hasAudience: () => true,
            someoneSpeaking: () => false,
            lastSpokenToAt: () => 0,
            beforeSpeaking: async () => decisions.shift()!,
        };
        const speech = new BotSpeech(voice, DEFAULT_REPLY_LIMITS, () => 1000);
        expect(speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('checking');
        await Promise.resolve();
        await Promise.resolve();
        expect(said).toEqual([]);
        // The bubble's audio is back with the new settings: asked again, and said to its person
        speech.audience(SPACE);
        await Promise.resolve();
        await Promise.resolve();
        expect(said).toEqual([[SPACE, 's1', 'Your interview is at 10.', 60000, KHALID]]);
    });
});

describe('a reply written for one person, when someone else walks up and the voice speaks to the whole bubble (#1993)', () => {
    const voiceWith = (retracted: string[]): SpeechVoice => ({
        say: () => true,
        hasAudience: () => true,
        someoneSpeaking: () => false,
        lastSpokenToAt: () => 0,
        retract: (_space, segmentId) => void retracted.push(segmentId),
    });

    it('stops what is being heard of it, and it counts as stopped', () => {
        const retracted: string[] = [];
        const speech = new BotSpeech(voiceWith(retracted), DEFAULT_REPLY_LIMITS, () => 1000);
        speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID);
        speech.heard(SPACE, 's1');

        expect(speech.hush(SPACE, reply(1))).toBe('stopped');
        expect(retracted).toEqual(['s1']);
        expect(speech.isSpeakingTo(7)).toBe(false);
    });

    it('takes back what had not begun to be heard, and it counts as not said', () => {
        const retracted: string[] = [];
        const speech = new BotSpeech(voiceWith(retracted), DEFAULT_REPLY_LIMITS, () => 1000);
        speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID);

        expect(speech.hush(SPACE, reply(1))).toBe('unsaid');
        expect(retracted).toEqual(['s1']);
        // Nothing of it is on its way any more
        expect(speech.hush(SPACE, reply(1))).toBeUndefined();
    });

    it('leaves a reply that is still being written, or waits for its person\'s audio, to be decided when it is said', () => {
        const writing = setup();
        writing.speech.begin(reply(1));
        expect(writing.speech.hush(SPACE, reply(1))).toBeUndefined();
        // Finished with the other person still there: not said
        writing.state.shared = true;
        expect(writing.speech.final(SPACE, reply(1), 'Your interview is at 10.', KHALID)).toBe('unsaid');
        expect(writing.said).toEqual([]);

        const waiting = setup({ audience: false });
        expect(waiting.speech.final(SPACE, reply(2), 'Your interview is at 10.', KHALID)).toBe('waiting');
        expect(waiting.speech.hush(SPACE, reply(2))).toBeUndefined();
        waiting.state.shared = true;
        waiting.state.audience = true;
        waiting.speech.audience(SPACE);
        expect(waiting.said).toEqual([]);
    });

    it('leaves every other reply alone', () => {
        const t = setup();
        t.speech.hush(SPACE, reply(1));
        expect(t.speech.final(SPACE, reply(2, 9), 'The demo is on Sunday.')).toBe('spoken');
    });
});

describe('what became of a reply (#2004)', () => {
    const settled = async (outcome: Promise<boolean>) => Promise.race([outcome, Promise.resolve('open' as const)]);

    it('is said, or not, as the voice had it', async () => {
        const t = setup();
        const said = t.speech.outcome(reply(1));
        t.speech.final(SPACE, reply(1), 'Hi!');
        await expect(said).resolves.toBe(true);
        t.state.sayWorks = false;
        const refused = t.speech.outcome(reply(2));
        t.speech.final(SPACE, reply(2), 'Hi again!');
        await expect(refused).resolves.toBe(false);
        t.state.speaking = true;
        const overtaken = t.speech.outcome(reply(3));
        t.speech.final(SPACE, reply(3), 'Too late.');
        await expect(overtaken).resolves.toBe(false);
    });

    it('is settled when a reply that waited for its audience is said, or given up', async () => {
        const t = setup({ audience: false });
        const waits = t.speech.outcome(reply(1));
        t.speech.final(SPACE, reply(1), 'Hi!');
        t.speech.settleUnsent(reply(1));
        expect(await settled(waits)).toBe('open');
        t.state.audience = true;
        t.speech.audience(SPACE);
        await expect(waits).resolves.toBe(true);
        t.state.audience = false;
        const left = t.speech.outcome(reply(2));
        t.speech.final(SPACE, reply(2), 'Anyone?');
        t.speech.spaceLeft(SPACE);
        await expect(left).resolves.toBe(false);
    });

    it('is no for a reply that never reached the voice', async () => {
        const t = setup();
        const never = t.speech.outcome(reply(1));
        t.speech.settleUnsent(reply(1));
        await expect(never).resolves.toBe(false);
    });
});

describe('"read it all", and a Brick set to read every answer whole', () => {
    const LONG = `Go on Thursday. It is cooler. ${'The spice shops close first, around seven in the evening. '.repeat(4)}`.trim();
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    function voiced(decide: Partial<TurnDecision> = {}, limits?: Partial<typeof DEFAULT_REPLY_LIMITS>) {
        const t = setup({ limits });
        const asked: string[] = [];
        const extras: string[] = [];
        const returned: string[] = [];
        const speaking: Array<[string, boolean]> = [];
        const next: { decision: TurnDecision } = { decision: { action: 'speak', ...decide } };
        t.voice.beforeSpeaking = async (_space, turn) => {
            asked.push(turn.turnId);
            if (turn.extra) extras.push(turn.turnId);
            return next.decision;
        };
        t.voice.unspoken = (_space, turn) => returned.push(turn.turnId);
        t.speech.onSpeaking = (_space, responseId, on) => speaking.push([responseId, on]);
        /** Says a reply and plays everything queued for it, part by part. */
        const say = async (id: string, text: string, onlyFor?: string) => {
            t.speech.final(SPACE, id, text, onlyFor);
            await settle();
        };
        const play = async () => {
            const last = t.said[t.said.length - 1];
            t.speech.heard(SPACE, last.segmentId);
            t.speech.played(last.segmentId);
            await settle();
        };
        return { ...t, asked, extras, returned, speaking, next, say, play };
    }

    it('says the start of a long reply and that the rest is in the chat, unasked, as before', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        await t.say(reply(1), LONG);
        const start = `Go on Thursday. It is cooler. ${SPOKEN_PHRASES.rest}`;
        expect(t.said.map((s) => s.text)).toEqual([start]);
        await t.play();
        expect(t.said).toHaveLength(1);
        expect(t.speaking).toEqual([
            [reply(1), true],
            [reply(1), false],
        ]);
    });

    it('reads the reply before in full, in parts, each asked for as its own spoken reply', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        const before = t.said.length - 1;
        for (let part = 0; part < 10; part++) await t.play();
        const read = t.said.slice(before).map((s) => s.text);
        expect(read.length).toBeGreaterThan(2);
        expect(read.every((text) => text.length <= 100)).toBe(true);
        expect(read.join(' ')).toBe(LONG);
        expect(t.asked.slice(1)).toEqual([reply(2), ...read.slice(1).map((_, i) => `${reply(2)}~${i + 2}`)]);
    });

    it.each([
        ['someone talks', (t: ReturnType<typeof voiced>) => (t.state.speaking = true)],
        ['someone taps Stop speaking', (t: ReturnType<typeof voiced>) => t.speech.stopReply(SPACE, reply(2))],
        ['the person says they are done', (t: ReturnType<typeof voiced>) => t.speech.endFor(SPACE, 7)],
        ['the bubble ends', (t: ReturnType<typeof voiced>) => t.speech.spaceLeft(SPACE)],
    ])('reads no further once %s', async (_what, stop) => {
        const t = voiced({ limits: { maxChars: 100 } });
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        const count = t.said.length;
        t.speech.heard(SPACE, t.said[count - 1].segmentId);
        stop(t);
        t.speech.played(t.said[count - 1].segmentId);
        await settle();
        expect(t.said).toHaveLength(count);
    });

    it('leaves the rest in the chat when the next part may not be spoken', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        const count = t.said.length;
        t.next.decision = { action: 'text' };
        await t.play();
        expect(t.said).toHaveLength(count);
    });

    it('gives back the part that was never heard, not the one before it', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        await t.play();
        t.speech.unplayed(SPACE, t.said[t.said.length - 1].segmentId);
        expect(t.returned).toEqual([`${reply(2)}~2`]);
    });

    it('keeps a reply written for one person for that person when it is read again', async () => {
        const t = voiced();
        await t.say(reply(1), 'Your code is in the drawer.', 'room_7');
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        expect(t.said[t.said.length - 1]).toMatchObject({ text: 'Your code is in the drawer.', onlyFor: 'room_7' });
    });

    it('says who the audio is for with "speaking", so a private reply read again under a public one stays private', async () => {
        const t = voiced();
        const audiences: Array<[string, boolean, string | undefined]> = [];
        t.speech.onSpeaking = (_space, responseId, on, onlyFor) => audiences.push([responseId, on, onlyFor]);
        await t.say(reply(1), 'Your code is in the drawer.', 'room_7');
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        await t.play();
        expect(audiences.slice(2)).toEqual([
            [reply(2), true, 'room_7'],
            [reply(2), false, 'room_7'],
        ]);
    });

    it('does not read someone a reply given to everyone before they arrived', async () => {
        const t = voiced();
        const present = [7];
        t.voice.peopleIn = () => present;
        await t.say(reply(1), 'The door code is in the drawer.');
        await t.play();
        present.push(8);
        t.speech.readItAll(SPACE, 8);
        await t.say(reply(2, 8), 'Here it is.');
        expect(t.said[t.said.length - 1].text).toBe('Here it is.');
    });

    it('reads someone a reply given to everyone while they were there', async () => {
        const t = voiced();
        t.voice.peopleIn = () => [7, 8];
        await t.say(reply(1), 'Go on Thursday.');
        await t.play();
        t.speech.readItAll(SPACE, 8);
        await t.say(reply(2, 8), 'Here it is.');
        expect(t.said[t.said.length - 1].text).toBe('Go on Thursday.');
    });

    it('reads it to the asker alone once anyone there was not there for it', async () => {
        const t = voiced();
        const present = [7];
        t.voice.peopleIn = () => present;
        t.voice.personIn = (_space, player) => `room_${player}`;
        await t.say(reply(1), 'The door code is in the drawer.');
        await t.play();
        present.push(8);
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        expect(t.said[t.said.length - 1]).toMatchObject({ text: 'The door code is in the drawer.', onlyFor: 'room_7' });
    });

    it('stops the part being read to everyone when someone walks in, and starts it again for the asker alone', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        const present = [7, 8];
        t.voice.peopleIn = () => present;
        t.voice.personIn = (_space, player) => `room_${player}`;
        const retracted: string[] = [];
        t.voice.retract = (_space, segmentId) => retracted.push(segmentId);
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        const playing = t.said[t.said.length - 1];
        expect(playing.onlyFor).toBeUndefined();
        t.speech.heard(SPACE, playing.segmentId);
        present.push(9);
        t.speech.arrived(SPACE, 9);
        expect(retracted).toEqual([playing.segmentId]);
        expect(t.said[t.said.length - 1]).toMatchObject({ text: playing.text, onlyFor: 'room_7' });
        await t.play();
        expect(t.said[t.said.length - 1].onlyFor).toBe('room_7');
    });

    it('reads the next part to the asker alone when someone came in between parts', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        const present = [7];
        t.voice.peopleIn = () => present;
        t.voice.personIn = (_space, player) => `room_${player}`;
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        expect(t.said[t.said.length - 1].onlyFor).toBeUndefined();
        present.push(9);
        await t.play();
        expect(t.said[t.said.length - 1].onlyFor).toBe('room_7');
    });

    it('reads no further once the person who asked has left, and asks for nothing more', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        const present = new Set([7, 8]);
        t.voice.peopleIn = () => [...present];
        t.voice.personIn = (_space, player) => (present.has(player) ? `room_${player}` : undefined);
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        const [said, asked] = [t.said.length, t.asked.length];
        present.delete(7);
        await t.play();
        expect(t.said).toHaveLength(said);
        expect(t.asked).toHaveLength(asked);
    });

    it('says nothing of it when they left while it was being settled, and gives the reply back', async () => {
        const t = voiced({ limits: { maxChars: 100 } });
        const present = new Set([7, 8]);
        t.voice.peopleIn = () => [...present];
        t.voice.personIn = (_space, player) => (present.has(player) ? `room_${player}` : undefined);
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        const said = t.said.length;
        t.speech.final(SPACE, reply(2), 'Here it is.');
        present.delete(7);
        await settle();
        expect(t.said).toHaveLength(said);
        expect(t.returned).toEqual([reply(2)]);
    });

    it('forgets what was said once the bot leaves the space', async () => {
        const t = voiced();
        await t.say(reply(1), 'Go on Thursday.');
        await t.play();
        t.speech.spaceLeft(SPACE);
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        expect(t.said[t.said.length - 1].text).toBe('Here it is.');
    });

    it.each(['wait', 'text'] as const)('gives back a part told to %s, as any part that is not said', async (action) => {
        const t = voiced({ limits: { maxChars: 100 } });
        await t.say(reply(1), LONG);
        await t.play();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(2), 'Here it is.');
        t.next.decision = { action };
        await t.play();
        expect(t.returned).toEqual([`${reply(2)}~2`]);
    });

    it('says the reply itself when there is nothing earlier to read', async () => {
        const t = voiced();
        t.speech.readItAll(SPACE, 7);
        await t.say(reply(1), 'Here it is.');
        expect(t.said.map((s) => s.text)).toEqual(['Here it is.']);
    });
});

describe('a Brick set to read every answer whole (on its maker\'s own speaking key)', () => {
    const LONG = `Go on Thursday. It is cooler. ${'The spice shops close first, around seven in the evening. '.repeat(4)}`.trim();
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    function whole() {
        const t = setup();
        const next: { decision: TurnDecision } = { decision: { action: 'speak', whole: true, limits: { maxChars: 100 } } };
        const returned: string[] = [];
        const present = [7];
        t.voice.beforeSpeaking = async () => next.decision;
        t.voice.unspoken = (_space, turn) => returned.push(turn.turnId);
        t.voice.peopleIn = () => present;
        t.voice.personIn = (_space, player) => `room_${player}`;
        const say = async (id: string, text: string, onlyFor?: string) => {
            t.speech.final(SPACE, id, text, onlyFor);
            await settle();
        };
        const play = async () => {
            const last = t.said[t.said.length - 1];
            t.speech.heard(SPACE, last.segmentId);
            t.speech.played(last.segmentId);
            await settle();
        };
        const playAll = async () => {
            for (let part = 0; part < 10; part++) await play();
        };
        return { ...t, next, returned, present, say, play, playAll };
    }

    it('reads all of it in parts without being asked, with no line about the rest', async () => {
        const t = whole();
        await t.say(reply(1), LONG);
        await t.playAll();
        expect(t.said.length).toBeGreaterThan(2);
        expect(t.said.every((s) => s.text.length <= 100)).toBe(true);
        expect(t.said.map((s) => s.text).join(' ')).toBe(LONG);
    });

    /** Who is there, for a test where people leave. */
    const whoIsThere = (t: ReturnType<typeof whole>) => {
        const here = new Set([7, 8]);
        const booked: number[] = [];
        t.voice.peopleIn = () => [...here];
        t.voice.personIn = (_space, player) => (here.has(player) ? `room_${player}` : undefined);
        t.voice.noteRecipient = (player) => booked.push(player);
        return { here, booked };
    };

    it('goes on for those still there once the person has left, with no further seconds booked to them', async () => {
        const t = whole();
        const { here, booked } = whoIsThere(t);
        await t.say(reply(1), LONG);
        here.delete(7);
        t.speech.left(SPACE, 7);
        await t.playAll();
        expect(t.said.map((s) => s.text).join(' ')).toBe(LONG);
        expect(booked).toEqual([7]);
        expect(t.speech.playerOfSegment(t.said[0].segmentId)).toBe(7);
        expect(t.speech.playerOfSegment(t.said[1].segmentId)).toBeUndefined();
    });

    it.each([
        ['nobody is left', (here: Set<number>) => here.clear(), undefined],
        ['it was for them alone', (here: Set<number>) => here.delete(7), 'room_7'],
    ])('reads no further once the person has left and %s', async (_what, leave, onlyFor) => {
        const t = whole();
        const { here } = whoIsThere(t);
        await t.say(reply(1), LONG, onlyFor);
        leave(here);
        await t.playAll();
        expect(t.said).toHaveLength(1);
    });

    it.each([
        ['letters', LONG, 100],
        ['Chinese', '香料店大约在晚上七点最先关门。'.repeat(12), 40],
    ])('cuts parts that can be said in the seconds a reply may take, on a key that allows more characters (%s)', async (_what, text, most) => {
        const t = whole();
        // 600 characters allowed, but only 10 seconds: at 10 letters a second, 100 letters a part (a Chinese character is 2.5)
        t.next.decision = { action: 'speak', whole: true, limits: { maxChars: 600, maxSeconds: 10 } };
        await t.say(reply(1), text);
        await t.playAll();
        expect(t.said.length).toBeGreaterThan(2);
        expect(t.said.every((s) => s.text.length <= most && s.maxMs === 10000)).toBe(true);
        expect(t.said.map((s) => s.text).join('').replace(/ /g, '')).toBe(text.replace(/ /g, ''));
    });

    it('reads no further once it is no longer so set, and gives the part back', async () => {
        const t = whole();
        await t.say(reply(1), LONG);
        t.next.decision = { action: 'speak', limits: { maxChars: 100 } };
        await t.playAll();
        expect(t.said).toHaveLength(1);
        expect(t.returned).toEqual([`${reply(1)}~2`]);
    });

    it('reads the rest to the person it is for alone once someone has come in', async () => {
        const t = whole();
        await t.say(reply(1), LONG);
        expect(t.said[0].onlyFor).toBeUndefined();
        t.present.push(9);
        await t.play();
        expect(t.said[1].onlyFor).toBe('room_7');
    });

    it('stops a later part for everyone when someone walks in, and starts it again for that person alone', async () => {
        const t = whole();
        await t.say(reply(1), LONG);
        await t.play();
        const playing = t.said[t.said.length - 1];
        t.speech.heard(SPACE, playing.segmentId);
        t.present.push(9);
        t.speech.arrived(SPACE, 9);
        expect(t.said[t.said.length - 1]).toMatchObject({ text: playing.text, onlyFor: 'room_7' });
    });

    it('keeps every part of a reply written for one person for that person', async () => {
        const t = whole();
        await t.say(reply(1), LONG, 'room_7');
        await t.playAll();
        expect(t.said.length).toBeGreaterThan(2);
        expect(t.said.every((s) => s.onlyFor === 'room_7')).toBe(true);
    });

    it('stops when someone talks', async () => {
        const t = whole();
        await t.say(reply(1), LONG);
        t.state.speaking = true;
        await t.playAll();
        expect(t.said).toHaveLength(1);
    });
});

describe('a newer answer ends an older reading', () => {
    const LONG = `Go on Thursday. It is cooler. ${'The spice shops close first, around seven in the evening. '.repeat(4)}`.trim();
    const NEWER = 'Yes, it opens at nine.';
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    /** A long reply being read in parts, on a Brick set to read everything. */
    async function reading() {
        const t = setup();
        const returned: string[] = [];
        const retracted: string[] = [];
        const over: number[] = [];
        /** While set, Orbit does not answer for a further part until `answer` is called. */
        const orbit: { slow: boolean; answer?: () => void } = { slow: false };
        const decision: TurnDecision = { action: 'speak', whole: true, limits: { maxChars: 100 } };
        t.voice.beforeSpeaking = (_space, turn) =>
            turn.extra && orbit.slow ? new Promise((resolve) => (orbit.answer = () => resolve(decision))) : Promise.resolve(decision);
        t.voice.unspoken = (_space, turn) => returned.push(turn.turnId);
        t.voice.retract = (_space, segmentId) => retracted.push(segmentId);
        t.speech.onOver = (_space, person) => over.push(person);
        const say = async (id: string, text: string) => {
            t.speech.final(SPACE, id, text);
            await settle();
        };
        const last = () => t.said[t.said.length - 1];
        const finish = async (segmentId: string) => {
            t.speech.heard(SPACE, segmentId);
            t.speech.played(segmentId);
            await settle();
        };
        await say(reply(1), LONG);
        return { ...t, returned, retracted, over, orbit, say, last, finish };
    }
    const texts = (t: { said: Array<{ text: string }> }) => t.said.map((s) => s.text);

    it('while a part is being heard: that part plays out, then the newer answer, and the rest stays in the chat', async () => {
        const t = await reading();
        const first = t.last().segmentId;
        t.speech.heard(SPACE, first);
        await t.say(reply(2), NEWER);
        const newer = t.last().segmentId;
        await t.finish(first);
        await t.finish(newer);
        expect(texts(t)).toEqual([t.said[0].text, NEWER]);
        expect(t.retracted).toEqual([]);
        expect(t.returned).toEqual([]);
    });

    it('with the next part waiting to play: it is taken back and given back', async () => {
        const t = await reading();
        await t.finish(t.last().segmentId);
        const second = t.last().segmentId;
        await t.say(reply(2), NEWER);
        expect(t.retracted).toEqual([second]);
        expect(t.returned).toEqual([`${reply(1)}~2`]);
        expect(t.over).toEqual([7]);
        await t.finish(t.last().segmentId);
        expect(t.said).toHaveLength(3);
        expect(t.last().text).toBe(NEWER);
    });

    it('between two parts, while the next is asked for: it is not said, and is given back', async () => {
        const t = await reading();
        t.orbit.slow = true;
        await t.finish(t.last().segmentId);
        await t.say(reply(2), NEWER);
        t.orbit.answer?.();
        await settle();
        expect(texts(t)).toEqual([t.said[0].text, NEWER]);
        expect(t.returned).toEqual([`${reply(1)}~2`]);
    });

    it('not for a greeting, which answers nobody', async () => {
        const t = await reading();
        const first = t.last().segmentId;
        await t.say('bot-1-greeting-player-9-aaa', 'Hi there!');
        await t.finish(first);
        expect(t.said).toHaveLength(3);
        expect(t.returned).toEqual([]);
    });
});

describe('knowing that words were heard whole', () => {
    const words = 'Shall I go ahead?';
    const listen = async (end: (t: ReturnType<typeof setup>) => void) => {
        const t = setup();
        let heard: boolean | undefined;
        void t.speech.heardWhole(reply(1), words).then((whole) => (heard = whole));
        t.speech.final(SPACE, reply(1), `I will send it. ${words}`);
        end(t);
        await new Promise((resolve) => setImmediate(resolve));
        return heard;
    };

    it('answers true only when the audio holding them was played to its end', async () => {
        expect(await listen((t) => (t.speech.heard(SPACE, 's1'), t.speech.played('s1', false, true)))).toBe(true);
        expect(await listen((t) => (t.speech.heard(SPACE, 's1'), t.speech.played('s1', true, false)))).toBe(false);
        expect(await listen((t) => t.speech.played('s1', false, true))).toBe(false);
        expect(await listen(() => undefined)).toBeUndefined();
    });
});
