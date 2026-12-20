import { describe, expect, it, vi } from 'vitest';
import type { StepsField } from '../ai/ToolSteps';

import { DmReplyService } from '../server/DmReplyService';
import { ConversationMemory } from '../memory/ConversationMemory';
import { ownResearch, beginResearch, researchAnswer, researchOf, creditResearch } from '../ai/Research';
import { ReplySteps } from '../ai/ToolSteps';

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

type Chunk = Record<string, unknown>;

function service(ownerUuid: string, show: boolean) {
    const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
    Object.assign(dm, {
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p', brick: { ownerUuid, isDefault: false } }),
        shouldShowToolCalls: async () => show,
        aiService: { generateBotResponseStream: vi.fn(stream), botLimitsFor: () => ({ fileTextChars: 2_000_000 }), readCharsFor: () => 50_000 },
        conversationMemory: new ConversationMemory(),
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
    });
    return dm;
}


const title = { doing: 'Searching', done: 'Web search', group: 'research', search: true };
const first = { kind: 'sources', payer: 'credit', receipt: 'act_test' } as const;
const second = { ...first, kind: 'web', fallback: true } as const;

async function* stream(): AsyncGenerator<Chunk> {
    yield { content: 'I used Exa.', done: false };
    yield { content: '', done: false, reset: true, toolSteps: [{ ...title, id: 'a' }] };
    yield { content: '', done: false, toolStepResults: [{ id: 'a', ok: false, note: 'private', research: first }] };
    yield { content: '', done: false, reset: true, toolSteps: [{ ...title, id: 'b' }] };
    yield { content: '', done: false, toolStepResults: [{ id: 'b', ok: true, research: second }] };
    yield { content: 'Tavily found a source.', done: true };
}

async function reply(owner: string, show: boolean, guest = false) {
    const fields: StepsField[] = [];
    const interim: string[] = [];
    const result = await (service(owner, show) as any).replyNow(BOT, { ...person, isGuest: guest }, 'search', [], {
        roomId: '!room',
        onSteps: async (field: StepsField) => void fields.push(field),
        onInterimMessage: async (text: string) => void interim.push(text),
    });
    return { fields, interim, result };
}

describe('research activity in an owner chat', () => {
    it.each([true, false])('keeps both calls and removes attribution from the answer with details shown = %s', async (show) => {
        const { fields, interim, result } = await reply(person.uuid, show);
        const field = fields.at(-1);
        expect(field?.state).toBe('done');
        expect(field?.steps.map((step) => step.research)).toEqual([first, second]);
        expect(JSON.stringify(fields)).not.toMatch(/private|exa|tavily/i);
        expect(result.text).toContain('source.');
        expect(result.text).not.toMatch(/tavily/i);
        expect(interim).toEqual(['I used web search.']);
    });
    it('never attaches receipts to guest or non-owner events and respects their hidden details', async () => {
        const guest = await reply(person.uuid, true, true);
        const other = await reply('different', true);
        expect(JSON.stringify([guest.fields, other.fields])).not.toContain('act_test');
        expect((await reply('different', false)).fields).toEqual([]);
    });
    it('uses a real personal connection, never a name or hostname fragment, to identify an account', () => {
        const entry = { serverName: 'Exa', serverUrl: 'https://mcp.exa.ai/mcp', connectionId: 'test' };
        expect(ownResearch('web_search_exa', entry)).toEqual({ kind: 'sources', app: 'exa' });
        expect(ownResearch('web_search_exa', { ...entry, connectionId: undefined })).toBeUndefined();
        expect(ownResearch('exa_search', { ...entry, serverUrl: 'https://mcp.exa.ai.example.test/' })).toBeUndefined();
        expect(ownResearch('exa_search', { ...entry, readyMade: true })).toBeUndefined();
        expect(ownResearch('other', { ...entry, keyApp: { definitionHash: 'test', operation: 'search' }, serverUrl: '' })?.app).toBe('exa');
        expect(researchOf({ research: first })).toBeUndefined();
        expect(creditResearch('web', { app: 'example', fallback: false }, '[x](#usage=../bad)').receipt).toBeUndefined();
    });
    it('allows the same App to read a page without opening a second App', () => {
        const turn = { tasks: [] };
        const one = beginResearch(turn, 'a')!;
        expect(beginResearch(turn, 'b')).toBeUndefined();
        one.outcome = 'worked';
        const next = beginResearch(turn, 'a')!;
        next.outcome = 'failed';
        expect(beginResearch(turn, 'b')).toBeUndefined();
    });
    it('removes suppressed parallel calls from the finished line', () => {
        const line = new ReplySteps();
        line.start([{ ...title, id: 'a' }, { ...title, id: 'b' }]);
        line.finish([{ id: 'a', ok: true, research: first }, { id: 'b', ok: false, skipped: true }]);
        line.end();
        expect(line.field().steps.map((step) => step.research)).toEqual([first]);
    });
    it('keeps documentation, inline code and links and translates attribution in Arabic', () => {
        const words = 'Exa documentation: `Tavily` [API](https://example.test/Exa)';
        expect(researchAnswer(words)).toBe(words);
        expect(researchAnswer('استخدمت Exa للبحث')).toBe('استخدمت البحث للبحث');
        expect(researchAnswer('I used instant_app_exa_search')).toBe('I used web search');
    });
});
