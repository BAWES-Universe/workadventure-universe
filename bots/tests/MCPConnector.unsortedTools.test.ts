/**
 * On a shared Brick a teammate's reply may not make the sorting call (it runs on what the Brick runs on for its holder). Tools
 * read by such a reply are sorted by the next one that may, without waiting for the list to be read again.
 */
import { describe, expect, it, vi } from 'vitest';

const post = vi.fn();
const get = vi.fn();
const put = vi.fn(async (..._args: unknown[]) => ({ data: {} }));
vi.mock('axios', () => ({
    default: { post: (...args: unknown[]) => post(...args), get: (...args: unknown[]) => get(...args), put: (...args: unknown[]) => put(...args), isCancel: () => false, isAxiosError: () => false },
}));
vi.mock('../mcp/outboundGuard', () => ({ checkOutboundUrl: async () => ({ allowed: true }), guardedLookup: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import { MCPConnector } from '../mcp/MCPConnector';

describe('tools first read by someone else’s reply', () => {
    it('are sorted by the next reply that may ask, once', async () => {
        get.mockImplementation(async (url: string) =>
            url.endsWith('/mcp-servers') ? { data: [{ id: 'srv-unsorted', name: 'Notes', serverUrl: 'https://notes.test/mcp', authType: 'none', enabled: true }] } : { data: { tools: [] } }
        );
        post.mockImplementation(async (_url: string, body: { method?: string; id?: unknown }) => ({
            data: { jsonrpc: '2.0', id: body.id, result: body.method === 'tools/list' ? { tools: [{ name: 'tidy', description: 'Tidies a page', inputSchema: { type: 'object' } }] } : {} },
            headers: {},
            status: 200,
        }));
        const suggest = vi.fn(async () => JSON.stringify({ tidy: 'changesThings' }));
        const discover = (options: { suggest?: typeof suggest }) => MCPConnector.discoverToolsWithMapping('bot-unsorted', 'http://orbit', 'token', 'service', options);

        await discover({});
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
        expect(suggest).not.toHaveBeenCalled();

        await discover({ suggest });
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
        expect(suggest).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(put.mock.calls[1][1])).toContain('changesThings');

        await discover({ suggest });
        expect(suggest).toHaveBeenCalledTimes(1);
    });
});
