/**
 * Telling Orbit how a reply through a person's own key went (#374). A report names the key and model the reply went out on, so Orbit can
 * drop one that arrives after the Brick moved to another key or model (key-refused message).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import { AdminApiService } from '../server/AdminApiService';

let server: http.Server;
let service: AdminApiService;
let asked: { url?: string; auth?: string; body?: Record<string, unknown> };

beforeAll(async () => {
    process.env.BOT_SERVICE_TOKEN = 'service-token';
    server = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            asked = { url: request.url, auth: request.headers.authorization, body: JSON.parse(body) };
            response.statusCode = 204;
            response.end();
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    service = new AdminApiService(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'admin-token');
});

beforeEach(() => {
    asked = {};
});

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('reporting how a reply on a person\'s own key went', () => {
    it('names the key and model the reply went out on, with the outcome', async () => {
        await service.reportAiHealth('bot-1', { ok: false, rejected: false, status: 400 }, { providerId: 'key-1', model: 'gpt-x' });
        expect(asked.url).toBe('/api/bots/bot-1/ai-health');
        expect(asked.auth).toBe('Bearer service-token');
        expect(asked.body).toEqual({ ok: false, rejected: false, status: 400, providerId: 'key-1', model: 'gpt-x' });
    });

    it('names the key alone when the reply was served to someone else (no model: it leaves the Brick\'s run of refused replies alone)', async () => {
        await service.reportAiHealth('bot-1', { ok: false, rejected: false, status: 400 }, { providerId: 'key-1' });
        expect(asked.body).toEqual({ ok: false, rejected: false, status: 400, providerId: 'key-1' });
    });

    it('cuts a custom model name to the 255 Orbit accepts, so the report is not lost to a 400', async () => {
        await service.reportAiHealth('bot-1', { ok: true }, { providerId: 'key-1', model: 'm'.repeat(300) });
        expect(asked.body).toEqual({ ok: true, providerId: 'key-1', model: 'm'.repeat(255) });
    });

    it('sends only the outcome when it is not told where the reply went out', async () => {
        await service.reportAiHealth('bot-1', { ok: true });
        expect(asked.body).toEqual({ ok: true });
    });
});
