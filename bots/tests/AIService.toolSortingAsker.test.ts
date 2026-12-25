import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';
import { openToolGate } from './helpers/openToolGate';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

/** Sorting a new tool is a small model call on what the Brick runs on for its owner, so someone else's reply never makes one. */

afterEach(() => vi.restoreAllMocks());

const suggestOf = async (forOthers: boolean) => {
    const discover = vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [], toolServerMap: new Map() } as never);
    const ai = openToolGate(new AIService(null!, null!, ''));
    await ai['buildTools']('bot1', undefined, { isConfigured: () => true } as never, 'dm', 'provider-1', undefined, false, null, false, forOthers);
    return discover.mock.calls[0][4]?.suggest;
};

describe('who a new tool is sorted on', () => {
    it('is sorted during the owner’s own reply', async () => {
        expect(await suggestOf(false)).toBeTypeOf('function');
    });

    it('is left for the owner during a reply to someone else', async () => {
        expect(await suggestOf(true)).toBeUndefined();
    });
});
