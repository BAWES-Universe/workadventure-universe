/**
 * What a tool server is told about who is asking: never the address, and nothing that can be made from it (#505).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { post, isCancel: () => false } }));
vi.mock('../mcp/outboundGuard', () => ({ checkOutboundUrl: async () => ({ allowed: true }), guardedLookup: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import { MCPConnector } from '../mcp/MCPConnector';
import { playerIdOf } from '../utils/playerId';

afterEach(() => {
    vi.unstubAllEnvs();
    post.mockReset();
});

describe('the player_id a tool server receives', () => {
    it('is not the address, nor made from it alone, and differs between servers', async () => {
        vi.stubEnv('SECRET_KEY', 'one-secret');
        post.mockResolvedValue({ status: 200, headers: {}, data: { jsonrpc: '2.0', id: '1', result: { content: [] } } });
        for (const url of ['https://one.example/mcp', 'https://two.example/mcp']) {
            await MCPConnector.executeToolCall('s-p', url, 'x', {}, 'none', undefined, undefined, 'sam@example.com');
        }
        const sent = post.mock.calls.flatMap(([, body]) => (body.method === 'initialize' ? [body.params.clientInfo.player_id as string] : []));
        expect(sent).toHaveLength(2);
        expect(new Set(sent).size).toBe(2);
        for (const id of sent) {
            expect(id).toMatch(/^player-[0-9a-f]{32}$/);
            expect(id).not.toBe(playerIdOf('sam@example.com'));
        }
        expect(JSON.stringify(post.mock.calls)).not.toContain('sam@example.com');
    });
});
