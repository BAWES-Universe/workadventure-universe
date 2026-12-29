/**
 * The game server holds no App credential. A call that carries one is refused before anything is sent, and neither the
 * credential nor the server address (it can carry a key in its query) reaches the log.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: { post: vi.fn(), isCancel: () => false } }));
vi.mock('../mcp/outboundGuard', () => ({ checkOutboundUrl: async () => ({ allowed: true }), guardedLookup: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import axios from 'axios';
import { MCPConnector } from '../mcp/MCPConnector';

afterEach(() => vi.restoreAllMocks());

describe('a call that carries its own credential', () => {
    it('is not sent, and nothing about it is logged', async () => {
        const logs = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
        const outcome = await MCPConnector.executeToolCall('s-h', 'https://tools.example/mcp?key=secret-key', 'x', {}, 'bearer', 'secret-token', undefined, 'u-sara');
        expect(outcome).toMatchObject({ outcome: 'not_sent' });
        expect(axios.post).not.toHaveBeenCalled();
        const logged = logs.flatMap((spy) => spy.mock.calls).map((call) => call.join(' ')).join('\n');
        expect(logged).not.toContain('secret-key');
        expect(logged).not.toContain('secret-token');
        expect(logged).not.toContain('tools.example');
    });
});
