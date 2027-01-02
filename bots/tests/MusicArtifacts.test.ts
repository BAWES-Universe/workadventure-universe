import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { turnMediaNotice, type TurnMedia } from '../ai/ArtifactMedia';
import { keepSongs, makesSongs, songTitle } from '../ai/MusicArtifacts';
import { FileParser } from '../services/FileParser';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

// A song a Brick makes is also kept as a Music artifact for whoever asked (game #1643)

beforeEach(() => {
    vi.stubEnv('BOT_ARTIFACTS_ENABLED', 'true');
    vi.spyOn(FileParser, 'validateUrl').mockResolvedValue(undefined as never);
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

const asker = { person: { signedIn: true, identifier: 'uuid-1', name: 'Khalid' }, chat: { kind: 'nearby' as const, ref: 'bubble-1' } };
const SONG_URL = 'https://files.example.com/0f8b2c1d4e5f6a7b8c9d.mp3';

function noted(tool: string, url: string, args: object = { prompt: 'lo-fi rain on the dunes' }, result: unknown = { audio_url: url }) {
    const ai = new AIService(null!, null!, '');
    const list: TurnMedia[] = [];
    ai['noteTurnMedia']([{ id: 't1', name: tool, result }], list, [{ id: 't1', name: tool, arguments: JSON.stringify(args) }], asker, 'bot1');
    return list;
}

const audioFetch = (contentType = 'audio/mpeg') => vi.fn(async () => new Response(new Uint8Array(1000), { headers: { 'content-type': contentType } })) as unknown as typeof fetch;

describe('which tools make songs', () => {
    it('takes a music maker, never speech, a search or a picture', () => {
        for (const name of ['generate_music', 'create_song', 'SUNO_GENERATE_SONG']) expect(makesSongs(name), name).toBe(true);
        for (const name of ['generate_speech', 'search_music', 'get_song', 'generate_image', 'send_audio']) expect(makesSongs(name), name).toBe(false);
    });

    it('names a song by what was asked, answered, the file or the prompt', () => {
        expect(songTitle({ title: 'Desert Drive' }, {}, SONG_URL, null)).toBe('Desert Drive');
        expect(songTitle({}, { content: [{ type: 'text', text: '{"title":"Neon Souk"}' }] }, SONG_URL, null)).toBe('Neon Souk');
        expect(songTitle({}, {}, 'https://x.example.com/Rain_on_dunes.mp3', 'p')).toBe('Rain on dunes');
        expect(songTitle({}, {}, SONG_URL, 'a slow song')).toBe('a slow song');
        expect(songTitle({}, {}, SONG_URL, null)).toBe('Song');
    });
});

describe('keeping them', () => {
    it('marks only the audio a music tool made, and tells the model how a new take becomes a version', () => {
        const list = noted('generate_music', SONG_URL);
        expect(list).toMatchObject([{ ref: 'm1', song: { title: 'lo-fi rain on the dunes', call: { botId: 'bot1', ...asker } } }]);
        expect(turnMediaNotice(list)).toContain('(m1) is saved to their Your artifacts');
        expect(noted('search_files', SONG_URL)[0].song).toBeUndefined();
        expect(noted('generate_music', 'https://files.example.com/cover.png')[0].song).toBeUndefined();
        expect(turnMediaNotice(noted('search_files', SONG_URL))).not.toContain('Your artifacts');
    });

    it('saves each once as a music artifact of whoever asked', async () => {
        const list = noted('generate_music', SONG_URL, { title: 'Desert Drive' });
        const admin = { makeArtifact: vi.fn(async () => ({}) as never) };
        const how = { admin, maxBytes: 5000, timeoutMs: 1000, fetch: audioFetch() };
        await Promise.all([keepSongs(list, how), keepSongs(list, how)]);
        expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        expect(admin.makeArtifact).toHaveBeenCalledWith(
            { botId: 'bot1', ...asker },
            { title: 'Desert Drive', kind: 'music', content: 'music' },
            1000,
            [expect.objectContaining({ name: 'song.mp3', contentType: 'audio/mpeg' })]
        );
    });

    it('saves nothing when artifacts may carry no media, and a refusal never throws', async () => {
        const admin = { makeArtifact: vi.fn(async () => Promise.reject(new Error('too large'))) };
        await keepSongs(noted('generate_music', SONG_URL), { admin, maxBytes: 0, timeoutMs: 1000, fetch: audioFetch() });
        expect(admin.makeArtifact).not.toHaveBeenCalled();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(keepSongs(noted('generate_music', SONG_URL), { admin, maxBytes: 5000, timeoutMs: 1000, fetch: audioFetch() })).resolves.toBeUndefined();
    });

    it('a new take put into a song artifact is its next version: no second artifact, no artifact card', async () => {
        const ai = new AIService(null!, null!, '');
        const list = noted('generate_music', SONG_URL);
        vi.stubGlobal('fetch', audioFetch());
        const song = { id: 'art-1', title: 'Desert Drive', kind: 'music', makerName: 'Imagine', version: 2 };
        const admin = { isConfigured: () => true, changeArtifact: vi.fn(async () => ({ artifact: song, version: { number: 2, summary: null }, hidden: false })) };
        const client = { isInSpace: () => true, getPersonForArtifacts: () => asker.person, sendChatMessage: vi.fn() };
        const result = await ai['runArtifactToolCall']('change_artifact', { id: 'art-1', media: [{ file: 'm1', name: 'song.mp3' }] }, {
            botClient: client as never, adminApiService: admin as never, spaceName: 'bubble-1', botId: 'bot1', playerId: 7, turnMedia: list,
        });
        vi.unstubAllGlobals();
        expect(result).toMatchObject({ success: true, version: 2, kind: 'music' });
        expect(client.sendChatMessage).not.toHaveBeenCalled();
        expect(list[0].song?.kept).toBe(true);
    });
});
