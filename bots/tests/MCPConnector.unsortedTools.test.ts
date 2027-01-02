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

/** One server as Orbit lists it now, with one tool whose labels say nothing. */
function serve(id: string, server: () => { serverUrl: string }) {
    get.mockImplementation(async (url: string) =>
        url.endsWith('/mcp-servers') ? { data: [{ id, name: 'Notes', authType: 'none', enabled: true, ...server() }] } : { data: { tools: [] } }
    );
    post.mockImplementation(async (url: string, body: { method?: string; id?: unknown }) => ({
        data: { jsonrpc: '2.0', id: body.id, result: body.method === 'tools/list' ? { tools: [{ name: url.includes('new') ? 'publish' : 'tidy', description: 'Does it', inputSchema: { type: 'object' } }] } : {} },
        headers: {},
        status: 200,
    }));
    put.mockClear();
}

describe('tools the small model could not sort', () => {
    it.each([
        ['it fails', () => Promise.reject(new Error('down'))],
        ['it says nothing', () => Promise.resolve('')],
    ])('are asked about again by the next reply that may, when %s', async (_how, first) => {
        const id = `srv-again-${_how}`;
        serve(id, () => ({ serverUrl: 'https://notes.test/mcp' }));
        const suggest = vi.fn(async () => JSON.stringify({ tidy: 'changesThings' }));
        suggest.mockImplementationOnce(first);
        const discover = () => MCPConnector.discoverToolsWithMapping(`bot-${id}`, 'http://orbit', 'token', 'service', { suggest });

        await discover();
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));

        await discover();
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
        expect(JSON.stringify(put.mock.calls[1][1])).toContain('changesThings');

        await discover();
        expect(suggest).toHaveBeenCalledTimes(2);
    });
});

describe('a server edited after its list was read', () => {
    it('is read again, and the old list is not saved as its own', async () => {
        let serverUrl = 'https://old.test/mcp';
        serve('srv-edited', () => ({ serverUrl }));
        const suggest = vi.fn(async () => '{}');
        const discover = (options: { suggest?: typeof suggest }) => MCPConnector.discoverToolsWithMapping('bot-edited', 'http://orbit', 'token', 'service', options);

        await discover({});
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
        serverUrl = 'https://new.test/mcp';
        const after = await discover({ suggest });
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
        expect(after.tools.map((tool: any) => tool.function.name)).toEqual(['publish']);
        expect(JSON.stringify(put.mock.calls[1][1])).not.toContain('tidy');
    });
});
