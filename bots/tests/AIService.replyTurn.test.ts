/**
 * A stream from the AI service says who its reply is for as it starts (#1993, Opus read of #2217: R1, R2): whoever sends
 * its pieces binds each reply id to that answer, not to a per-person mark that a newer turn or a departure can change.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';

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
