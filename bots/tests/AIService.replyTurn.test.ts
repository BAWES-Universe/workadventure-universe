/**
 * A stream from the AI service says who its reply is for as it starts (#1993, Opus read of #2217: R1, R2): whoever sends
 * its pieces binds each reply id to that answer, not to a per-person mark that a newer turn or a departure can change.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService, someoneNew } from '../ai/AIService';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

function service() {
    const ai = new AIService(null!, null!, '');
    (ai as unknown as { conversationMemory: unknown }).conversationMemory = {
        getMemory: () => undefined,
        getConversationContext: () => '',
        turnStarts: () => undefined,
        leavesOut: () => false,
    };
    return ai;
}

function client(others: string[]) {
    return { othersWith: () => others, replyStarts: vi.fn(), releaseSpeech: vi.fn(), getPersonForArtifacts: () => null };
}

describe('AIService.replyTurnOf', () => {
    it.each([
        ['alone', [] as string[], true],
        ['with someone else', ['uuid-2'], false],
    ])('says whether the reply of a turn that starts %s is for the person alone', async (_how, others, alone) => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const ai = service();
        const bot = client(others);
        const stream = ai.generateBotResponseStream('bot1', 7, 'hi', '', 'none', 'bubble-1', '', bot as never);
        expect(ai.replyTurnOf(stream)).toEqual({});
        await stream.next().catch(() => undefined);
        expect(bot.replyStarts).toHaveBeenCalledWith('bubble-1', 7, alone);
        expect(ai.replyTurnOf(stream)).toEqual({ alone });
    });

    it('knows nothing of a stream it did not make, and decides nothing for a direct message', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const ai = service();
        expect(ai.replyTurnOf((async function* () {})())).toBeUndefined();
        const dm = ai.generateBotResponseStream('bot1', 7, 'hi', '', 'none', 'matrix-dm', '', undefined, undefined, undefined, undefined, 'dm');
        await dm.next().catch(() => undefined);
        expect(ai.replyTurnOf(dm)?.alone).toBeUndefined();
    });
});

describe('AIService: what a reply written again is told it just said (#1993, Opus L1 on #2217)', () => {
    const PLAIN = 'rules\n\nCRITICAL: You just repeated yourself. DO NOT repeat this.';
    const QUOTED = 'rules\n\nCRITICAL: You just said "Your Salary plan says 1,200.". DO NOT repeat this.';

    /** The instructions the retry's turn is written with, whoever the stream finds to be here as it starts. */
    async function instructionsFor(others: string[] | undefined, options: { channel?: 'world' | 'dm'; quoted?: string; noClient?: boolean } = {}) {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const ai = service();
        const turn = vi.spyOn(ai as never, 'generateTurn' as never).mockImplementation((async function* () {
            yield { content: '', done: true };
        }) as never);
        const bot = options.noClient ? undefined : client(others as string[]);
        const stream = ai.generateBotResponseStream('bot1', 7, 'hi', PLAIN, 'none', options.channel === 'dm' ? 'matrix-dm' : 'bubble-1', '', bot as never, undefined, undefined, undefined, options.channel ?? 'world', undefined, undefined, undefined, true, false, false, undefined, 'quoted' in options ? options.quoted : QUOTED);
        for await (const _chunk of stream) void _chunk;
        expect(turn).toHaveBeenCalled();
        return String((turn.mock.calls[0] as unknown[])[3]);
    }

    it('quotes the first try only when the person is alone with the bot as the new try starts', async () => {
        expect(await instructionsFor([])).toBe(QUOTED);
    });

    it('never quotes it when someone else is there as the new try starts, even if the caller saw the person alone a moment before', async () => {
        expect(await instructionsFor(['uuid-2'])).toBe(PLAIN);
    });

    it('does not quote it when nobody can tell who is there', async () => {
        expect(await instructionsFor(undefined)).toBe(PLAIN);
    });

    it('quotes it in a direct message, and uses the plain words when no quote was given', async () => {
        expect(await instructionsFor(['uuid-2'], { channel: 'dm', noClient: true })).toBe(QUOTED);
        expect(await instructionsFor([], { quoted: undefined })).toBe(PLAIN);
    });
});

describe('someoneNew: whether someone reads now who did not before (#1993, Opus L2 on #2217)', () => {
    it('counts one more of the people the bot cannot name as someone new, and fewer or the same as nobody', () => {
        // People the bot cannot name all read as the same mark
        expect(someoneNew(['stranger'], ['stranger', 'stranger'])).toBe(true);
        expect(someoneNew(['stranger', 'stranger'], ['stranger'])).toBe(false);
        expect(someoneNew(['stranger', 'stranger'], ['stranger', 'stranger'])).toBe(false);
    });

    it('treats the person alone before as nobody to match, and an answer it cannot give as nobody new', () => {
        expect(someoneNew(undefined, ['uuid-2'])).toBe(true);
        expect(someoneNew(undefined, [])).toBe(false);
        expect(someoneNew(['uuid-2'], undefined)).toBe(false);
        expect(someoneNew(['uuid-2'], ['uuid-3'])).toBe(true);
    });
});
