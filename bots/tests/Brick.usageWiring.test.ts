import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AIService } from '../ai/AIService';
import { stepOf } from '../ai/replySteps';
import type { BrickNote } from '../ai/BrickTools';
import { USAGE_LINK, USAGE_LINE, USAGE_RETRY } from '../ai/UsageTools';
import { AdminApiService } from '../server/AdminApiService';
import { DmReplyService } from '../server/DmReplyService';
import { ConversationMemory } from '../memory/ConversationMemory';
import { MCPConnector } from '../mcp/MCPConnector';
import { openToolGate } from './helpers/openToolGate';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

const botId = 'sample-brick';
const person = { matrixUserId: '@sample:chat.test', uuid: 'sample-owner', name: 'Nori', isGuest: false };
const brick = { ownerUuid: person.uuid, ownerId: 'unused-orbit-id', isDefault: false };
const roomId = '!sample:chat.test';
const time = '2026-12-17T08:20:00Z';
const asked = { status: 'asked', created: true, askedAt: time } as const;
const facts = { status: 'ok', starting: true, extra: false, billing: true, purchase: false } as const;

function setup() {
    const memory = { userUuid: person.uuid, isGuest: false, dmRoomId: roomId, pendingBricks: [] as BrickNote[] };
    const service = openToolGate(new AIService(null!, null!, ''));
    Object.assign(service, { conversationMemory: { getMemory: () => memory } });
    const admin = {
        isConfigured: () => true,
        askForUsage: vi.fn().mockResolvedValue({ ...asked, balance: 871349 }),
        usageCostFacts: vi.fn().mockResolvedValue({ ...facts, total: 871349 }),
    };
    service.noteBrick(botId, brick);
    return { service, memory, admin };
}

describe('the actual dispatcher and service boundary', () => {
    it('only offers usage and requests in the owner DM of an active personal Brick', async () => {
        const { service, admin } = setup();
        vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [], toolServerMap: new Map() } as never);
        const names = async (id: string, channel: 'world' | 'dm' = 'dm', client?: unknown) => {
            const { tools } = await service['buildTools'](botId, client as never, admin as never, channel, undefined, { signedIn: true, identifier: id });
            return tools.map(tool => tool.function.name).filter(name => name === 'ask_for_more' || name === 'show_usage').sort();
        };
        expect(await names(person.uuid)).toEqual(['ask_for_more', 'show_usage']);
        expect(await names(person.uuid, 'world')).toEqual([]);
        expect(await names('visitor')).toEqual([]);
        service.noteBrick(botId, { ...brick, deleted: true });
        expect(await names(person.uuid)).toEqual([]);
        service.noteBrick(botId, undefined);
        expect(await names(person.uuid)).toEqual([]);
    });

    it('keeps figures and cost facts out of both tool results and the model’s follow-up messages', async () => {
        const { service, memory, admin } = setup();
        const calls = [
            { id: 'u', name: 'show_usage', arguments: JSON.stringify({ cost: true }) },
            { id: 'a', name: 'ask_for_more', arguments: JSON.stringify({ category: 'apps' }) },
        ];
        const dispatch = (channel: 'dm' | 'world', present?: string[], others = false) => service['executeToolCalls'](
            calls, undefined, admin as never, new Map(), undefined, undefined, botId, 4, undefined, null, false, 'own-key',
            undefined, present, false, others, false, undefined, channel
        );
        for (const denied of [await dispatch('world'), await dispatch('dm', ['other']), await dispatch('dm', undefined, true)]) {
            expect(denied.map(r => r.result)).toEqual([{ error: USAGE_LINK }, { error: USAGE_LINK }]);
        }
        expect(memory.pendingBricks).toEqual([]);
        expect(admin.askForUsage).not.toHaveBeenCalled();
        const result = await dispatch('dm');
        expect(admin.usageCostFacts).toHaveBeenCalledExactlyOnceWith(botId, person.uuid);
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, person.uuid, 'apps');
        expect(memory.pendingBricks).toEqual([{ kind: 'usage', at: expect.any(Number) }]);
        expect(result[0].result.note).toContain(USAGE_LINE);
        const step = stepOf(1, '', calls, result.map(r => ({ id: r.id, name: r.name, text: service['formatToolResult'](r, botId) })));
        expect(step.results).toHaveLength(2);
        for (const record of [JSON.stringify(result.map(r => r.result)), JSON.stringify(step)]) {
            expect(record).not.toMatch(/871349|billing|2026-12|purchased|sample-owner|sample-brick/);
        }
    });

    it('reuses authenticated Brick calls and never reads member usage, even on missing routes', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'sample-token');
        const post = vi.spyOn(axios, 'request')
            .mockResolvedValueOnce({ data: { ...asked, amount: 871349 } })
            .mockResolvedValueOnce({ data: { ...facts, remaining: 871349 } })
            .mockRejectedValue(new Error('404'));
        const admin = new AdminApiService('https://orbit.test', 'sample-admin');
        expect(await admin.askForUsage(botId, person.uuid, 'apps')).toEqual(asked);
        expect(await admin.usageCostFacts(botId, person.uuid)).toEqual(facts);
        const path = 'https://orbit.test/api/bricks/sample-brick/usage/';
        expect(post.mock.calls.map(([req]) => [req.method, req.url, req.data, req.headers?.Authorization])).toEqual([
            ['post', path + 'ask-for-more', { personId: person.uuid, category: 'apps' }, 'Bearer sample-token'],
            ['post', path + 'facts', { personId: person.uuid }, 'Bearer sample-token'],
        ]);
        expect(await admin.askForUsage(botId, person.uuid, 'computer')).toEqual({ status: 'unreadable' });
        expect(await admin.usageCostFacts(botId, person.uuid)).toEqual({ status: 'unreadable' });
    });

    it('adds the card and exact words to an actual DM and overrides fabricated usage or success', async () => {
        const { admin } = setup();
        const dm = Object.create(DmReplyService.prototype) as DmReplyService;
        const memory = new ConversationMemory();
        // The production store supplies this after creating the first message's memory.
        Object.assign(memory, {
            setUserUuid(id: string, player: number, userUuid: string, signedIn: boolean) {
                const turn = memory.getMemory(id, player);
                if (turn) Object.assign(turn, { userUuid, isGuest: !signedIn });
            },
        });
        let blocked = false;
        Object.assign(dm, {
            playerIds: new Map(), nextPlayerId: -1, loadedBots: new Set([botId]), botManager: { getBot: () => null }, adminApiService: admin,
            getBotConfig: async () => ({ botId, name: 'Sample', brick, aiProviderRef: 'p' }), shouldShowToolCalls: async () => false,
            aiService: {
                generateBotResponseStream: async function* (_id: string, playerId: number) {
                    if (blocked) {
                        const { runUsageTool } = await import('../ai/UsageTools');
                        await runUsageTool('ask_for_more', { category: 'computer' }, { admin, botId, direct: true, ownerUuid: person.uuid, memory: memory.getMemory(botId, playerId) });
                    }
                    yield { content: 'I asked and you now have 871349.', done: true };
                },
                botLimitsFor: () => ({ fileTextChars: 100 }), readCharsFor: () => 100,
            },
            conversationMemory: memory, conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
            collectImageUrls: async () => [],
        });
        const reply = await dm['replyNow'](botId, person, 'How much do I have left?', [], { roomId });
        expect(reply?.text).toBe(USAGE_LINE);
        expect(reply?.bricks).toEqual([{ kind: 'usage', at: expect.any(Number) }]);
        blocked = true;
        admin.askForUsage.mockRejectedValue(new Error('offline'));
        const denied = await dm['replyNow'](botId, person, 'Ask for more computer time', [], { roomId });
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, person.uuid, 'computer');
        expect(denied?.text).toBe(USAGE_RETRY);
        expect(denied?.bricks).toBeUndefined();
    });
});
