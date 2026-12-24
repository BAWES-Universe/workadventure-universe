/** How a linked device's answer is shown and said. The voice worker, Orbit and the keys are stand-ins: nothing here costs money. */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { SpokenVoice, wavToMp3, type SpokenVoicePorts } from '../devices/SpokenVoice';
import { CAPTION_MAX, spokenFrom } from '../devices/spokenText';
import type { HelloPreviewAnswer } from '../voice/VoiceHello';

vi.mock('../ai/encryption', () => ({ decryptApiKey: (value: string) => `key-of-${value}` }));

describe('what a device shows and says of an answer', () => {
    it('is its first two sentences, as plain words', () => {
        expect(spokenFrom('**Sure!** Here is the [plan](https://x.test/p). It has three parts.')).toEqual({ said: 'Sure! Here is the plan.', caption: 'Sure! Here is the plan.', more: true });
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
        expect(more).toBe(true);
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
        }
    });
    it('gives the voice reply back when no sound came', async () => {
        const down = harness(UNIVERSE, { ok: false, kind: 'down' });
        const broken = harness(UNIVERSE);
        broken.ports.toMp3.mockResolvedValue(null);
        const thrown = harness(UNIVERSE);
        thrown.ports.preview.mockRejectedValue(new Error('socket'));
        for (const { voice, ports } of [down, broken, thrown]) {
            expect(await voice.speak(INPUT)).toBeNull();
            expect(ports.allowance.releaseVoiceReply).toHaveBeenCalledExactlyOnceWith('b', { turnId: INPUT.turnId });
        }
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
    it('is nothing for bytes that are no sound', async () => {
        expect(await wavToMp3(Buffer.from('not a wav'), FFMPEG)).toBeNull();
    });
});
