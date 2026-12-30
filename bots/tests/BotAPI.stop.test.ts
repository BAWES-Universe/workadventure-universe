import { describe, it, expect, vi } from 'vitest';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BotAPI } from '../server/BotAPI';

async function listening() {
    const api: any = new BotAPI({} as any, {} as any, {} as any, []);
    api.start(0);
    await new Promise<void>((resolve) => api.server.once('listening', resolve));
    return api;
}

const serving = async (handler: Parameters<typeof createServer>[1]) => {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
};

describe('Stopping the API server', () => {
    it('does not wait for a request that is still being answered', async () => {
        const api = await listening();
        const asked = new Promise<void>((resolve) => {
            api.server.removeAllListeners('request');
            api.server.on('request', (_request: unknown, response: any) => {
                response.write('first words');
                resolve();
            });
        });
        const answer = fetch(`http://127.0.0.1:${api.server.address().port}/`).then((r) => r.text());
        const cut = expect(answer).rejects.toThrow();
        await asked;
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await api.stop(50);
        await cut;
        expect(warned).toHaveBeenCalledOnce();
        warned.mockRestore();
    });

    it('is done at once when nothing is being answered', async () => {
        const api = await listening();
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await api.stop(5_000);
        expect(warned).not.toHaveBeenCalled();
        warned.mockRestore();
    });

    it('waits for an answer that finishes in time', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        let arrived: () => void;
        const reached = new Promise<void>((resolve) => {
            arrived = resolve;
        });
        const { server, url } = await serving((_request, response) => {
            arrived();
            setTimeout(() => response.end('done'), 20);
        });
        const answer = new Promise<string>((resolve) =>
            get(url, { agent: false }, (response) => {
                let body = '';
                response.on('data', (chunk) => (body += String(chunk)));
                response.on('end', () => resolve(body));
            })
        );
        await reached;

        await BotAPI.prototype.stop.call({ server }, 1500);
        expect(await answer).toBe('done');
    }, 2000);
});
