/**
 * A Universe share address (`<Orbit>/a/<id>`) asked of read_web_page is read with read_artifact (10 Dec: a bot read a pasted
 * link as a web page and got only the frame around the artifact). Orbit still decides, and the id is never added to what the
 * person pointed at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/FileParser', () => ({
    FileParser: {
        sniffContentType: vi.fn(async () => 'text/html'),
        parseFile: vi.fn(async () => ({ type: 'webpage', url: 'https://example.com/', mimeType: 'text/html', text: 'page text', summary: 'Web page' })),
    },
}));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';
import { FileParser } from '../services/FileParser';
import { openToolGate } from './helpers/openToolGate';

const ID = '0b7c1d2e-1111-4222-8333-944455556666';
const summary = { id: ID, title: 'Quests board', kind: 'app', makerName: 'Scout', version: 3 };

beforeEach(() => {
    vi.stubEnv('BOT_ARTIFACTS_ENABLED', 'true');
    vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [], toolServerMap: new Map() } as never);
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function admin(overrides: Record<string, unknown> = {}) {
    return {
        isConfigured: () => true,
        orbitUrls: () => ['https://orbit.example'],
        readArtifact: vi.fn(async () => ({ artifact: summary, version: { number: 3, summary: null }, content: '<h1>Quests</h1>', hidden: false })),
        ...overrides,
    };
}

function service(memory?: Record<string, unknown>) {
    const ai = openToolGate(new AIService(null!, null!, ''));
    (ai as unknown as { conversationMemory: unknown }).conversationMemory = { getMemory: () => memory };
    return ai;
}

const dm = (history: Array<{ sender: string; message: string }> = []) => ({
    userUuid: 'uuid-9',
    playerName: 'Alice',
    dmRoomId: '!dm:matrix.test',
    pendingArtifacts: [],
    conversationHistory: history,
});

const readPage = (url: string) => ({ id: 'w1', name: 'read_web_page', arguments: JSON.stringify({ url }) });

describe('read_web_page on a Universe share address', () => {
    it('reads the artifact with read_artifact, with only what the person pointed at', async () => {
        const memory = dm([{ sender: 'person', message: `what is in https://orbit.example/a/${ID}` }]);
        const orbit = admin();
        const [result] = await service(memory)['executeToolCalls']([readPage(`https://orbit.example/a/${ID}`)], undefined, orbit as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3);
        expect(orbit.readArtifact).toHaveBeenCalledWith(ID, expect.objectContaining({ botId: 'bot1', referencedArtifactIds: [ID] }), null);
        expect(FileParser.parseFile).not.toHaveBeenCalled();
        // Answered as the artifact reader's result, which is how it is told to the model and kept out of a group's ears (#1993)
        expect(result.id).toBe('w1');
        expect(result.name).toBe('read_artifact');
        expect(JSON.stringify(result.result)).toContain('Quests');
    });

    it('never adds the address to what the person pointed at: a link the model wrote reaches only what Orbit allows anyway', async () => {
        const orbit = admin();
        await service(dm([{ sender: 'person', message: 'show me the board' }]))['executeToolCalls']([readPage(`https://orbit.example/a/${ID}`)], undefined, orbit as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3);
        const [, call] = orbit.readArtifact.mock.calls[0] as unknown as [string, { referencedArtifactIds?: string[] }];
        expect(call.referencedArtifactIds ?? []).not.toContain(ID);
    });

    it('reads any other address as a web page', async () => {
        const orbit = admin();
        const [result] = await service(dm())['executeToolCalls']([readPage(`https://other.example/a/${ID}`)], undefined, orbit as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3);
        expect(orbit.readArtifact).not.toHaveBeenCalled();
        expect(FileParser.parseFile).toHaveBeenCalled();
        expect(result.name).toBe('read_web_page');
    });

    it('keeps the web reader where artifacts are off or there is no Orbit', async () => {
        vi.stubEnv('BOT_ARTIFACTS_ENABLED', '');
        const off = admin();
        const [result] = await service(dm())['executeToolCalls']([readPage(`https://orbit.example/a/${ID}`)], undefined, off as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3);
        expect(off.readArtifact).not.toHaveBeenCalled();
        expect(result.name).toBe('read_web_page');

        vi.stubEnv('BOT_ARTIFACTS_ENABLED', 'true');
        const none = admin({ isConfigured: () => false });
        const [unset] = await service(dm())['executeToolCalls']([readPage(`https://orbit.example/a/${ID}`)], undefined, none as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3);
        expect(none.readArtifact).not.toHaveBeenCalled();
        expect(unset.name).toBe('read_web_page');
    });

    it('ends only its own call when the arguments cannot be read, never the whole round', async () => {
        const orbit = admin();
        const results = await service(dm())['executeToolCalls'](
            [{ id: 'w1', name: 'read_web_page', arguments: 'null' }, readPage('https://other.example/page')],
            undefined, orbit as never, undefined, 'uuid-9', 'matrix-dm', 'bot1', -3
        );
        expect(results).toHaveLength(2);
        expect(results[1].name).toBe('read_web_page');
        expect(orbit.readArtifact).not.toHaveBeenCalled();
    });

    it("tells the model in read_web_page's description, only where it has read_artifact", async () => {
        const describe = async (orbit: unknown) => {
            const { tools } = await service()['buildTools']('bot1', undefined, orbit as never, 'dm');
            return (tools as Array<{ function: { name: string; description: string } }>).find((tool) => tool.function.name === 'read_web_page')?.function.description ?? '';
        };
        expect(await describe(admin())).toContain('read_artifact');
        vi.stubEnv('BOT_ARTIFACTS_ENABLED', '');
        expect(await describe(admin())).not.toContain('read_artifact');
    });
});
