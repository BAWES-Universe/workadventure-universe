import { afterEach, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { newReportTurn, REPORT_TOOL } from '../ai/ReportTools';
import type { ToolServerEntry } from '../mcp/MCPConnector';
import { openToolGate } from './helpers/openToolGate';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

it('records every step before a report placed first and lets each read see the preceding writes', async () => {
    const service = openToolGate(new AIService(null!, null!, ''));
    const memory = { userUuid: 'uuid-alice', isGuest: false, playerName: 'Alice', conversationHistory: [], pendingBricks: [] };
    Object.assign(service, { conversationMemory: { getMemory: () => memory } });
    service.noteBrick('b1', { isDefault: false, ownerId: 'owner-1', ownerUuid: memory.userUuid });

    const turn = newReportTurn('$local-round');
    const history: string[] = [];
    const snapshots: string[][] = [];
    const admin = {
        isConfigured: () => true,
        sendBrickReport: vi.fn(async () => {
            history.push('report');
            snapshots.push(turn.steps.map((step) => step.name));
            return {
                sent: true, id: 'n1', takeBackKey: 'k1',
                note: { kind: 'problem', area: 'apps', effect: 'stopped', title: 'Failed: App', operation: 'app', failure: 'failed', retried: false },
            };
        }),
    };
    // These App actions have no read-only classification. A new action must wait its turn too.
    const servers = new Map<string, ToolServerEntry>();
    for (const name of ['move_once', 'denied', 'failed', 'move_again']) {
        servers.set(name, { serverId: 'local', serverUrl: '', authType: 'none' });
    }
    vi.spyOn(service['toolGate'], 'decide').mockImplementation(async ({ toolName }) => {
        if (toolName === 'denied') return { kind: 'refuse', why: 'off', line: 'Turned off.' } as const;
        return { kind: 'run' } as const;
    });

    let x = 0;
    const client = { getState: () => ({ getPosition: () => {
        history.push(`read ${x}`);
        return { x, y: 0 };
    } }) };
    // Only the external call is replaced. A write yields once before its effect becomes visible.
    const transport = service as unknown as { callWithSessionFallback(entry: ToolServerEntry, name: string): Promise<unknown> };
    const invoked = vi.spyOn(transport, 'callWithSessionFallback').mockImplementation(async (_entry, name) => {
        history.push(name);
        await Promise.resolve();
        if (name === 'failed') throw new Error('Fixture failed');
        history.push(`committed ${++x}`);
        return { success: true };
    });

    const calls = [REPORT_TOOL, 'get_bot_position', 'move_once', 'denied', 'failed', 'get_bot_position', 'move_again', 'get_bot_position']
        .map((name, index) => ({
            id: String(index), name,
            arguments: name === REPORT_TOOL ? JSON.stringify({ kind: 'problem', area: 'apps', effect: 'stopped' }) : '{}',
        }));
    const results = await service['executeToolCalls'](
        calls, client as never, admin as never, servers, memory.userUuid, undefined, 'b1', 7, undefined, null,
        false, 'own-key', undefined, undefined, false, false, false, undefined, 'dm', undefined, turn,
        { apps: servers, offered: new Set(calls.map((call) => call.name)) }
    );

    expect(results.map(({ id, name }) => ({ id, name }))).toEqual(calls.map(({ id, name }) => ({ id, name })));
    expect(results[0].result).toMatchObject({ sent: true });
    expect(results[3].result).toMatchObject({ error: expect.stringContaining('Turned off.') });
    expect(results[4].result).toMatchObject({ error: expect.stringContaining('Fixture failed') });
    expect(invoked.mock.calls.map(([, name]) => name)).toEqual(['move_once', 'failed', 'move_again']);
    expect(snapshots).toEqual([calls.slice(1).map((call) => call.name)]);
    expect([results[1], results[5], results[7]].map(({ result }) => result.x)).toEqual([0, 1, 2]);
    expect(history).toEqual(['read 0', 'move_once', 'committed 1', 'failed', 'read 1', 'move_again', 'committed 2', 'read 2', 'report']);
});
