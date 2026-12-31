import { expect, it, vi } from 'vitest';
import { AdminApiService } from '../server/AdminApiService';

function service(data: unknown) {
    const orbit = new AdminApiService('http://orbit.test', 'admin-token');
    (orbit as unknown as { brickCall: unknown }).brickCall = vi.fn().mockResolvedValue({ data });
    return orbit;
}

it('counts an acknowledgement only when Orbit says so, and passes a claim through as it came', async () => {
    for (const action of ['event', 'notice']) {
        await expect(service({ ok: true }).reportWork({ action, key: 'k' })).resolves.toEqual({ ok: true });
        for (const other of ['<html></html>', '', {}, undefined]) {
            await expect(service(other).reportWork({ action, key: 'k' })).rejects.toThrow('Orbit did not acknowledge');
        }
    }
    await expect(service({ diagnostic: null, notice: null }).reportWork({ action: 'claim' })).resolves.toEqual({ diagnostic: null, notice: null });
});
