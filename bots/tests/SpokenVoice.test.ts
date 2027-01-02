/** How a linked device's answer is shown and said. The voice worker, Orbit and the keys are stand-ins: nothing here costs money. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { SpokenVoice, wavToMp3, type SpokenVoicePorts } from '../devices/SpokenVoice';
import { CAPTION_MAX, REST_MAX, heardWords, spokenFrom } from '../devices/spokenText';
import { holdsAKey } from '../matrix/KeyInChat';
import type { HelloPreviewAnswer } from '../voice/VoiceHello';

vi.mock('../ai/encryption', () => ({ decryptApiKey: (value: string) => `key-of-${value}` }));

describe('what a device shows and says of an answer', () => {
    it('is its first two sentences, as plain words', () => {
        expect(spokenFrom('**Sure!** Here is the [plan](https://x.test/p). It has three parts.')).toEqual({ said: 'Sure! Here is the plan.', caption: 'Sure! Here is the plan.', rest: 'It has three parts.', more: true });
        expect(spokenFrom('Yes.')).toEqual({ said: 'Yes.', caption: 'Yes.', more: false });
    });
    it('says there is more when a link, picture or code is all that is left out', () => {
        for (const answer of ['See [the plan](https://x.test/p).', 'Here it is. https://x.test/p', 'Done. ![cat](https://x.test/c.png)', 'Run this.\n```\nls\n```'])
            expect(spokenFrom(answer).more).toBe(true);
    });
    it('keeps the language, Arabic included', () => {
        expect(spokenFrom('الساعة الآن الثانية عشرة. هل تريد شيئًا آخر؟ قل لي.').said).toBe('الساعة الآن الثانية عشرة. هل تريد شيئًا آخر؟');
    });
    it('is cut at a word, to what the board holds', () => {
        const long = `${'word '.repeat(100)}end.`;
        const { said, caption, more } = spokenFrom(long);
        expect(Array.from(caption).length).toBeLessThanOrEqual(CAPTION_MAX);
        expect(caption.endsWith('word…')).toBe(true);
        expect(said.length).toBeGreaterThan(caption.length);
        // All of it is in what is said, which a board that shows `words` shows
        expect(more).toBe(false);
    });
    it('keeps what comes after the spoken sentences to be read', () => {
        expect(spokenFrom('Two eggs and flour. Mix them well. Then fry it\nin a pan.')).toEqual({
            said: 'Two eggs and flour. Mix them well.',
            caption: 'Two eggs and flour. Mix them well.',
            rest: 'Then fry it in a pan.',
            more: false,
        });
        expect(spokenFrom('البيض والطحين جاهزان. اخلطهما جيدًا. ثم اقلِه في المقلاة؟').rest).toBe('ثم اقلِه في المقلاة؟');
    });
    it('cuts what is read at the end of a sentence, and then says there is more', () => {
        const { rest, more } = spokenFrom(`Yes. Here it is. ${'This line is read. '.repeat(40)}`);
        expect(Array.from(rest!).length).toBeLessThanOrEqual(REST_MAX);
        expect(rest!.endsWith('This line is read.')).toBe(true);
        expect(more).toBe(true);
    });
    it('cuts at a word when no sentence ends in time', () => {
        const { rest, more } = spokenFrom(`Yes. Here it is. ${'word '.repeat(200)}`);
        expect(rest!.endsWith('word…')).toBe(true);
        expect(more).toBe(true);
    });
    it('starts what is read after what was said, also when one sentence was too long to say', () => {
        const { said, rest, more } = spokenFrom(`${'word '.repeat(160)}end.`);
        expect(said.endsWith('word…')).toBe(true);
        expect(`${said.slice(0, -1)} ${rest}`).toBe(`${'word '.repeat(160)}end.`);
        expect(more).toBe(false);
    });
    it('shows nothing of what was heard when a chat would hide part of it, key or not', () => {
        const heard = 'my verification code is 482913';
        expect(holdsAKey(heard)).toBe(false);
        expect(heardWords(heard)).toEqual({ lang: 'en' });
    });
    it('drops code, addresses and marks that turn text around', () => {
        expect(spokenFrom('Run this:\n```\nrm -rf /\n```\nSee https://x.test/a now‮.').said).toBe('Run this: See now .');
    });
});

const OWN = { speaks: true as const, providers: { speech: { providerId: 'key-1', owner: true } }, replyLimits: { maxChars: 600, maxSeconds: 30 } };
const UNIVERSE = { speaks: true as const, providers: { speech: { providerId: 'ua', owner: false } }, replyLimits: { maxChars: 600, maxSeconds: 30 } };
const DEFAULT = { providerId: 'ua', adapter: 'soniox', model: 'm', voiceId: 'v' };

function harness(active: unknown = OWN, heard: HelloPreviewAnswer = { ok: true, wav: Buffer.from('wav'), ms: 5 }) {
    const report = vi.fn();
    const ports = {
        voice: vi.fn(() => ({ active: async () => active, sessionSettings: async () => ({ speech: { adapter: 'a', model: 'm', voiceId: 'own', key: 'k' }, expression: 'natural' }), report }) as never),
        orbit: { getVoiceCredentials: vi.fn(async () => ({ apiKeyEncrypted: 'enc' }) as never), getVoiceLimits: vi.fn(async () => ({ replyCharacters: 500, replySeconds: 15 })) },
        allowance: { checkVoiceAllowance: vi.fn(async () => ({ allowed: true }) as never), releaseVoiceReply: vi.fn(async () => true) },
        books: { claim: vi.fn(async (): Promise<string | null> => 'claim-1'), spoken: vi.fn(async (_turnId: string, _claim: string, _seconds: number, _payer: 'universe-ai' | 'owner') => undefined) },
        preview: vi.fn(async (..._args: Parameters<SpokenVoicePorts['preview']>) => heard),
        toMp3: vi.fn(async (): Promise<Buffer | null> => Buffer.from('mp3')),
    };
    return { voice: new SpokenVoice(ports), ports, report };
}
const INPUT = { botId: 'b', userId: 'u', turnId: 'dev:d:s:t', text: 'It is noon.', defaultVoice: DEFAULT };

describe('the sound of a spoken answer', () => {
    it("is the Brick's own voice on its own key, and touches no allowance", async () => {
        const { voice, ports, report } = harness();
        expect(await voice.speak(INPUT)).toEqual(Buffer.from('mp3'));
        expect(ports.preview.mock.calls[0][0]).toMatchObject({ speech: { voiceId: 'own' }, text: 'It is noon.', maxSeconds: 30, lang: 'en' });
        expect(ports.allowance.checkVoiceAllowance).not.toHaveBeenCalled();
        expect(report).toHaveBeenCalledWith('key-1', 'speech', { ok: true });
        expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 1, 'owner');
    });
    it('is counted as one voice reply before it is spoken on Universe AI', async () => {
        const { voice, ports } = harness(UNIVERSE);
        await voice.speak(INPUT);
        expect(ports.allowance.checkVoiceAllowance).toHaveBeenCalledWith('b', { userId: 'u', isGuest: false, turnId: INPUT.turnId });
        expect(ports.allowance.releaseVoiceReply).not.toHaveBeenCalled();
    });
    it('is not made when the voice replies are used up, or Orbit cannot be asked', async () => {
        for (const answer of [{ allowed: false }, null]) {
            const { voice, ports } = harness(UNIVERSE);
            ports.allowance.checkVoiceAllowance.mockResolvedValue(answer as never);
            expect(await voice.speak(INPUT)).toBeNull();
            expect(ports.preview).not.toHaveBeenCalled();
            expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 0, 'universe-ai');
        }
    });
    it('claims the longest it may take and who pays before anything is asked for', async () => {
        const own = harness();
        await own.voice.speak(INPUT);
        expect(own.ports.books.claim).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 30, 'owner');
        const shared = harness(UNIVERSE);
        await shared.voice.speak(INPUT);
        expect(shared.ports.books.claim).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 30, 'universe-ai');
    });
    it('asks the provider for nothing once the turn is over, however long the setting up took', async () => {
        const { voice, ports } = harness(UNIVERSE);
        const stillOn = vi.fn(async () => false);
        expect(await voice.speak({ ...INPUT, stillOn })).toBeNull();
        expect(stillOn).toHaveBeenCalledTimes(1);
        expect(ports.preview).not.toHaveBeenCalled();
        expect(ports.allowance.releaseVoiceReply).toHaveBeenCalledTimes(1);
        expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 0, 'universe-ai');
    });
    it('says what it may have bought when something breaks on the way', async () => {
        const asked = harness(UNIVERSE);
        asked.ports.preview.mockRejectedValue(new Error('gone'));
        expect(await asked.voice.speak(INPUT)).toBeNull();
        expect(asked.ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 30, 'universe-ai');

        const before = harness(UNIVERSE);
        before.ports.allowance.checkVoiceAllowance.mockRejectedValue(new Error('gone'));
        expect(await before.voice.speak(INPUT)).toBeNull();
        expect(before.ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 0, 'universe-ai');
    });
    it('gives the voice reply back only when the provider certainly made nothing', async () => {
        const free: HelloPreviewAnswer[] = [
            { ok: false, kind: 'busy' },
            { ok: false, kind: 'refused' },
            { ok: false, kind: 'provider', rejected: true },
            { ok: false, kind: 'provider', status: 429, rejected: false },
        ];
        for (const answer of free) {
            const { voice, ports } = harness(UNIVERSE, answer);
            expect(await voice.speak(INPUT)).toBeNull();
            expect(ports.allowance.releaseVoiceReply).toHaveBeenCalledExactlyOnceWith('b', { turnId: INPUT.turnId });
            expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 0, 'universe-ai');
        }
    });
    it('keeps it counted, at the longest it may have been, when that is not known', async () => {
        const unknown: HelloPreviewAnswer[] = [
            { ok: false, kind: 'down' },
            { ok: false, kind: 'refused', mayHaveSpoken: true },
            { ok: false, kind: 'provider', status: 500, rejected: false },
            { ok: false, kind: 'provider', rejected: false },
        ];
        for (const answer of unknown) {
            const { voice, ports } = harness(UNIVERSE, answer);
            expect(await voice.speak(INPUT)).toBeNull();
            expect(ports.allowance.releaseVoiceReply).not.toHaveBeenCalled();
            expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 30, 'universe-ai');
        }
    });
    it('is never longer than the voice worker takes, also where a character counts as two', async () => {
        const { voice, ports } = harness();
        const sending = vi.fn();
        await voice.speak({ ...INPUT, text: `${'𐐀'.repeat(550)}.`, sending });
        const [{ text }] = ports.preview.mock.calls[0];
        expect(text.length).toBeLessThanOrEqual(1000);
        expect(text).toBe(`${'𐐀'.repeat(499)}…`);
        // The board is told the same words, not the ones asked for
        expect(sending).toHaveBeenCalledExactlyOnceWith(text);
    });
    it('names the version of their key in what it tells Orbit about it', async () => {
        const versioned = { ...OWN, providers: { speech: { providerId: 'key-1', owner: true, keyVersion: 'v7' } } };
        const fine = harness(versioned);
        await fine.voice.speak(INPUT);
        expect(fine.report).toHaveBeenCalledExactlyOnceWith('key-1', 'speech', { ok: true }, 'v7');
        const refused = harness(versioned, { ok: false, kind: 'provider', rejected: true });
        await refused.voice.speak(INPUT);
        expect(refused.report).toHaveBeenCalledExactlyOnceWith('key-1', 'speech', { ok: false, rejected: true }, 'v7');
    });
    it('gives the voice reply back when a request the worker turned down meets a stop', async () => {
        const { voice, ports } = harness(UNIVERSE);
        const stop = new AbortController();
        ports.preview.mockImplementation(async () => {
            stop.abort();
            return { ok: false, kind: 'busy' };
        });
        expect(await voice.speak({ ...INPUT, signal: stop.signal })).toBeNull();
        expect(ports.allowance.releaseVoiceReply).toHaveBeenCalledTimes(1);
        expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 0, 'universe-ai');
    });
    it('is counted when it was made and could not be turned into MP3', async () => {
        const { voice, ports } = harness(UNIVERSE, { ok: true, wav: Buffer.from('wav'), ms: 2400 });
        ports.toMp3.mockResolvedValue(null);
        expect(await voice.speak(INPUT)).toBeNull();
        expect(ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 3, 'universe-ai');
        expect(ports.allowance.releaseVoiceReply).not.toHaveBeenCalled();
    });
    it('is made at most once for a turn', async () => {
        const { voice, ports } = harness(UNIVERSE);
        ports.books.claim.mockResolvedValue(null);
        expect(await voice.speak(INPUT)).toBeNull();
        expect(ports.allowance.checkVoiceAllowance).not.toHaveBeenCalled();
        expect(ports.preview).not.toHaveBeenCalled();
    });
    it('asks the provider for nothing after a stop, and counts what a stop cut into', async () => {
        const before = harness(UNIVERSE);
        const stopped = new AbortController();
        stopped.abort();
        expect(await before.voice.speak({ ...INPUT, signal: stopped.signal })).toBeNull();
        expect(before.ports.books.claim).not.toHaveBeenCalled();
        expect(before.ports.preview).not.toHaveBeenCalled();

        const between = harness(UNIVERSE);
        const later = new AbortController();
        between.ports.allowance.checkVoiceAllowance.mockImplementation(async () => {
            later.abort();
            return { allowed: true } as never;
        });
        expect(await between.voice.speak({ ...INPUT, signal: later.signal })).toBeNull();
        expect(between.ports.preview).not.toHaveBeenCalled();
        expect(between.ports.allowance.releaseVoiceReply).toHaveBeenCalledTimes(1);

        const during = harness(UNIVERSE);
        const last = new AbortController();
        during.ports.preview.mockImplementation(async () => {
            last.abort();
            return { ok: false, kind: 'down' };
        });
        expect(await during.voice.speak({ ...INPUT, signal: last.signal })).toBeNull();
        expect(during.ports.books.spoken).toHaveBeenCalledExactlyOnceWith(INPUT.turnId, 'claim-1', 30, 'universe-ai');
        expect(during.ports.allowance.releaseVoiceReply).not.toHaveBeenCalled();
    });
    it('is the Universe AI default voice for a Brick with none of its own turned on', async () => {
        for (const reason of ['off', 'no-profile']) {
            const { voice, ports } = harness({ speaks: false, reason });
            await voice.speak(INPUT);
            expect(ports.preview.mock.calls[0][0]).toMatchObject({ speech: { voiceId: 'v', key: 'key-of-enc' }, maxSeconds: 15 });
            expect(ports.allowance.checkVoiceAllowance).toHaveBeenCalledTimes(1);
        }
    });
    it("is nothing when the Brick's own voice fails, never somebody else's money", async () => {
        for (const reason of ['key-down', 'provider', 'universe', 'orbit']) {
            const { voice, ports } = harness({ speaks: false, reason });
            expect(await voice.speak(INPUT)).toBeNull();
            expect(ports.orbit.getVoiceCredentials).not.toHaveBeenCalled();
            expect(ports.preview).not.toHaveBeenCalled();
        }
        const { voice } = harness({ speaks: false, reason: 'off' });
        expect(await voice.speak({ ...INPUT, defaultVoice: null })).toBeNull();
    });
});

const FFMPEG = process.env.FFMPEG_PATH ?? '/usr/bin/ffmpeg';
(existsSync(FFMPEG) ? describe : describe.skip)('a WAV turned into what the board plays', () => {
    it('is mono 24 kHz MP3', async () => {
        const wav = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ac', '2', '-ar', '48000', '-f', 'wav', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 });
        const mp3 = await wavToMp3(wav, FFMPEG);
        expect(mp3!.byteLength).toBeGreaterThan(3000);
        expect(mp3!.byteLength).toBeLessThan(12_000);
    });
    /** Bursts of speech-band noise with pauses, at the level asked for, as a WAV. */
    const speechLike = (volume: string, seconds: number) =>
        execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.5:seed=7:duration=${seconds}`, '-af', `highpass=f=150,lowpass=f=4000,tremolo=f=3:d=0.9,volume=${volume}`, '-ac', '1', '-ar', '24000', '-f', 'wav', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 });
    /** Integrated loudness and true peak, as the board would get them. */
    const levels = (mp3: Buffer) => {
        const { stderr } = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', 'pipe:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'], { input: mp3, encoding: 'utf8' });
        const summary = stderr.slice(stderr.lastIndexOf('Integrated loudness:'));
        // Silence has no peak to name, so it reads as NaN
        return { loudness: Number(/I:\s+(-?[\d.]+)/.exec(summary)![1]), peak: Number(/Peak:\s+(-?[\d.]+)/.exec(summary)?.[1]) };
    };

    it.each([
        ['a quiet voice', '-4dB', 6],
        ['a louder voice', '8dB', 6],
        ['a very short line', '2dB', 1.2],
    ])('brings %s to about -14 LUFS without clipping', async (_label, volume, seconds) => {
        const { loudness, peak } = levels((await wavToMp3(speechLike(volume, seconds), FFMPEG))!);
        expect(loudness).toBeGreaterThan(-17);
        expect(loudness).toBeLessThan(-12);
        expect(peak).toBeLessThan(0);
    });
    // Too short for the loudness meter, which needs 0.4 seconds
    it('lifts a line as short as one word, without clipping', async () => {
        const word = speechLike('2dB', 0.3);
        const { peak } = levels((await wavToMp3(word, FFMPEG))!);
        expect(peak).toBeGreaterThan(levels(word).peak + 3);
        expect(peak).toBeLessThan(0);
    });
    it('cuts the deep bass, which the board cannot play', async () => {
        // A voice with a hum as strong as itself far below it
        const wav = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=2:sample_rate=24000', '-f', 'lavfi', '-i', 'sine=frequency=50:duration=2:sample_rate=24000', '-filter_complex', 'amix=inputs=2', '-f', 'wav', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 });
        const band = (sound: Buffer, frequency: number): number => {
            const { stderr } = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', 'pipe:0', '-af', `bandpass=f=${frequency}:width_type=q:w=5,volumedetect`, '-f', 'null', '-'], { input: sound, encoding: 'utf8' });
            return Number(/mean_volume:\s+(-?[\d.]+)/.exec(stderr)![1]);
        };
        const mp3 = (await wavToMp3(wav, FFMPEG))!;
        expect(band(mp3, 1000) - band(mp3, 50)).toBeGreaterThan(band(wav, 1000) - band(wav, 50) + 12);
    });
    it('does not lift silence into noise', async () => {
        const silence = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '1', '-f', 'wav', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 });
        const mp3 = await wavToMp3(silence, FFMPEG);
        expect(levels(mp3!).loudness).toBeLessThanOrEqual(-60);
    });
    it('is nothing for bytes that are no sound', async () => {
        expect(await wavToMp3(Buffer.from('not a wav'), FFMPEG)).toBeNull();
    });
});
