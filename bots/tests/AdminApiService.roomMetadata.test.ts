import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AdminApiService } from '../server/AdminApiService';

const ROOM = 'https://play.example/@/bawes/office/finance';

describe('room names from Orbit', () => {
    afterEach(() => vi.restoreAllMocks());

    it('asks with the admin token', async () => {
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { universeName: 'BAWES', worldName: 'Office', roomName: 'Finance' } });

        const metadata = await new AdminApiService('https://orbit.example', 'admin-token').getRoomMetadata(ROOM);

        expect(metadata).toEqual({ universeName: 'BAWES', worldName: 'Office', roomName: 'Finance' });
        expect(get).toHaveBeenCalledWith(
            'https://orbit.example/api/room/info?slug=bawes%2Foffice%2Ffinance',
            expect.objectContaining({ headers: { Authorization: 'Bearer admin-token' } }),
        );
    });

    it('keeps the token off plain http in production', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });

        await new AdminApiService('http://orbit.example', 'admin-token').getRoomMetadata(ROOM);

        expect(get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: {} }));
        vi.unstubAllEnvs();
    });

    it('sends the token over http to a local Orbit outside production', async () => {
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });

        await new AdminApiService('http://localhost:3000', 'admin-token').getRoomMetadata(ROOM);

        expect(get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: { Authorization: 'Bearer admin-token' } }));
    });

    it('sends no header without a token', async () => {
        vi.stubEnv('ADMIN_API_TOKEN', '');
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });

        await new AdminApiService('https://orbit.example').getRoomMetadata(ROOM);

        expect(get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: {} }));
        vi.unstubAllEnvs();
    });
});
