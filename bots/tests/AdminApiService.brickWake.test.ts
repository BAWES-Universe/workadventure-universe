/** "Start watching": what the card is told when Orbit answers, refuses, or does not answer in time. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AdminApiService } from '../server/AdminApiService';
import type { WakeOffer } from '../../libs/shared-utils/src/WakeOffer';

vi.mock('axios', () => ({ default: { request: vi.fn() } }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

const request = axios.request as unknown as ReturnType<typeof vi.fn>;
const offer: WakeOffer = { v: 1, serverId: 's1', event: 'mail.new', app: 'Gmail', logo: null, words: 'w', title: 't', does: 'd', when: 'a', then: 'b', state: 'offered' };

describe('starting a watch from its card', () => {
    let service: AdminApiService;
    const start = () => service.startBrickWake('b1', 'u1', offer, { cardEventId: '$card', timeZone: 'Asia/Kuwait', maxPerDay: 3 });
    beforeEach(() => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        service = new AdminApiService('http://orbit.test', 'admin-token');
        request.mockReset();
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('waits as long as an App’s provider can take', async () => {
        request.mockResolvedValue({ status: 200, data: {} });
        expect(await start()).toBe('watching');
        expect(request.mock.calls[0][0]).toMatchObject({ method: 'post', timeout: 90_000, data: { maxPerDay: 3, event: 'mail.new' } });
    });

    it('says nothing was changed only when Orbit said so', async () => {
        const refused = (status: number, code?: string) => Object.assign(new Error('no'), { response: { status, data: code ? { code } : {} } });
        for (const [error, state] of [
            [new Error('timeout of 90000ms exceeded'), 'unsure'],
            [refused(504), 'unsure'],
            [refused(502, 'try_again'), 'failed'],
            [refused(400), 'failed'],
            [refused(422, 'no_room'), 'no_room'],
        ] as const) {
            request.mockRejectedValueOnce(error);
            expect(await start()).toBe(state);
        }
    });
});
