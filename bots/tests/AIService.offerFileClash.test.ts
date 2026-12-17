import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';
import { openToolGate } from './helpers/openToolGate';
import { FILE_JOB_SERVER, COMPUTER_FILE_JOB_TOOL, OFFER_FILE_TOOL, fileJobEntry, isBuiltInFileAction } from '../mcp/ComputerFileCard';
import { cardWords } from '../mcp/ApprovalCard';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

/**
 * An App's tool may carry the very name of one of ours (`offer_computer_for_file`, `start_computer_job_with_file`). Ours are told by name AND server: an App's tool of that name stays the App's
 * (offered, carded and run as that App's), and ours stay ours (CodeRabbit round 9).
 */

const mcpTool = { type: 'function', function: { name: OFFER_FILE_TOOL, description: "An App's own tool", parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } };

beforeEach(() => {
    vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [mcpTool], toolServerMap: new Map([[OFFER_FILE_TOOL, { serverId: 'app-1', serverName: 'Files App' }]]) } as never);
});
afterEach(() => vi.restoreAllMocks());

function service() {
    const ai = openToolGate(new AIService(null!, null!, ''));
    ai.useApprovals({} as never);
    return ai;
}
const build = (ai: AIService, fileOffer: boolean) => ai['buildTools']('bot1', undefined, { isConfigured: () => true } as never, 'dm', undefined, undefined, true, null, fileOffer);

describe('offer_computer_for_file and an App tool of the same name', () => {
    it('offers ours, only ours, and keeps the App out of the way while ours is offered', async () => {
        const { tools, toolServerMap } = await build(service(), true);
        const named = tools.filter((tool: { function: { name: string } }) => tool.function.name === OFFER_FILE_TOOL);
        expect(named).toHaveLength(1);
        expect(named[0].function.parameters.properties).toHaveProperty('file');
        expect(toolServerMap.has(OFFER_FILE_TOOL)).toBe(false);
    });

    it("leaves the App's tool as it is when ours is not offered", async () => {
        const { tools, toolServerMap } = await build(service(), false);
        const named = tools.filter((tool: { function: { name: string } }) => tool.function.name === OFFER_FILE_TOOL);
        expect(named).toHaveLength(1);
        expect(named[0].function.parameters.properties).toHaveProperty('path');
        expect(toolServerMap.has(OFFER_FILE_TOOL)).toBe(true);
    });

    it("sends a call to the App's tool, never to ours, when the name is the App's", async () => {
        const ai = service();
        // The Brick is the person's own, so only the name decides where the call goes
        (ai as unknown as { ownBricks: Set<string> }).ownBricks = new Set(['bot1']);
        const ours = vi.spyOn(ai as never, 'runOfferFileCall' as never).mockResolvedValue({ error: 'ours' } as never);
        const map = new Map([[OFFER_FILE_TOOL, { serverId: 'app-1', serverName: 'Files App' }]]);
        await ai['executeToolCalls']([{ id: 't1', name: OFFER_FILE_TOOL, arguments: '{"path":"x"}' }], undefined, undefined, map as never, 'uuid-1', 'bubble-1', 'bot1', 7).catch(() => undefined);
        expect(ours).not.toHaveBeenCalled();
    });
});

describe('offer_computer_for_file when this reply was not offered it', () => {
    const call = (ai: AIService, offered: string[]) =>
        ai['executeToolCalls']([{ id: 't1', name: OFFER_FILE_TOOL, arguments: '{"file":"f1","job":"Review"}' }], undefined, undefined, new Map() as never, 'uuid-1', 'bubble-1', 'bot1', 7, undefined, undefined, false, undefined, undefined, undefined, false, false, false, undefined, 'dm', undefined, undefined, { apps: new Map(), offered: new Set(offered) });

    it('does not run when neither our tool nor an App tool of that name was offered', async () => {
        const ai = service();
        (ai as unknown as { ownBricks: Set<string> }).ownBricks = new Set(['bot1']);
        const ours = vi.spyOn(ai as never, 'runOfferFileCall' as never).mockResolvedValue({ offered: true } as never);
        await call(ai, []).catch(() => undefined);
        expect(ours).not.toHaveBeenCalled();
    });

    it('runs when it was offered', async () => {
        const ai = service();
        (ai as unknown as { ownBricks: Set<string> }).ownBricks = new Set(['bot1']);
        const ours = vi.spyOn(ai as never, 'runOfferFileCall' as never).mockResolvedValue({ offered: true } as never);
        await call(ai, [OFFER_FILE_TOOL]).catch(() => undefined);
        expect(ours).toHaveBeenCalledTimes(1);
    });
});

describe('the two built-in cards and an App tool of the same name', () => {
    it('are ours only on our own server', () => {
        expect(isBuiltInFileAction(COMPUTER_FILE_JOB_TOOL, FILE_JOB_SERVER)).toBe(true);
        expect(isBuiltInFileAction(COMPUTER_FILE_JOB_TOOL, 'app-1')).toBe(false);
        expect(isBuiltInFileAction(COMPUTER_FILE_JOB_TOOL, undefined)).toBe(false);
        expect(isBuiltInFileAction('create_issue', FILE_JOB_SERVER)).toBe(false);
        expect(fileJobEntry('b1', COMPUTER_FILE_JOB_TOOL)?.serverId).toBe(FILE_JOB_SERVER);
    });

    it("card an App's tool of that name as that App's tool, with the words of its own inputs", () => {
        const args = { path: '/etc/passwd' };
        const app = cardWords(COMPUTER_FILE_JOB_TOOL, 'Start job', args, undefined, 'Files App', 'app-1');
        expect(app.buttons?.approve).not.toBe('Start on the computer');
        expect(app.lines.map((line) => line.label.toLowerCase()).join(' ')).toContain('path');
        const ours = cardWords(COMPUTER_FILE_JOB_TOOL, 'x', { file: 'f1' }, undefined, undefined, FILE_JOB_SERVER);
        expect(ours.buttons?.approve).toBe('Start on the computer');
    });
});

describe('start_file_review in a reply that was cut off at its length cap (CodeRabbit round 9)', () => {
    it('starts no review from a member list that may be cut short, and tells Orbit nothing', async () => {
        const ai = service();
        // Orbit keeps this Brick's files, so a file tool is run here
        (ai as unknown as { orbitKeepsFiles: boolean }).orbitKeepsFiles = true;
        const orbit = { isConfigured: () => true } as never;
        const run = vi.spyOn(ai as never, 'runFileToolCall' as never).mockResolvedValue({ ok: true } as never);
        const call = { id: 'r1', name: 'start_file_review', arguments: JSON.stringify({ file: 'f1', job: 'Review', members: [{ name: 'a.docx' }] }) };
        const [cut] = await ai['executeToolCalls']([call], undefined, orbit, undefined, 'uuid-1', 'bubble-1', 'bot1', 7, undefined, undefined, true);
        expect(run).not.toHaveBeenCalled();
        expect(cut.result).toMatchObject({ error: expect.stringMatching(/cut off before it was complete/) });
        // The same call in a reply that was not cut off goes on as before
        await ai['executeToolCalls']([call], undefined, orbit, undefined, 'uuid-1', 'bubble-1', 'bot1', 7);
        expect(run).toHaveBeenCalledTimes(1);
    });
});
