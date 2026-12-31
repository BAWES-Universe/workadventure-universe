/** What Sentry may hold of a request that carries a spoken turn. */
import { describe, expect, it } from 'vitest';
import { isDeviceTurnRequest, withoutDeviceTurnRequest } from '../utils/sentryDeviceTurns';

describe('a spoken turn and Sentry', () => {
    it('keeps nothing of the request but its address, and leaves other requests alone', () => {
        const request = { url: 'http://bots:3001/api/devices/turns?after=1', headers: { authorization: 'Bearer bdu_x' }, data: 'OggS', query_string: 'after=1', cookies: {} };
        expect(withoutDeviceTurnRequest({ request: { ...request } }).request).toEqual({ url: request.url });
        const other = { url: 'http://bots:3001/api/bots', headers: { accept: '*/*' } };
        expect(withoutDeviceTurnRequest({ request: { ...other } }).request).toEqual(other);
        expect(withoutDeviceTurnRequest({})).toEqual({});
    });
    it('knows the routes a turn comes in by, as a path or a whole address', () => {
        for (const url of ['/api/devices/turns', '/api/devices/turns/sound', 'http://bots:3001/api/devices/turns/stop']) expect(isDeviceTurnRequest(url)).toBe(true);
        for (const url of ['/api/bots', '', undefined]) expect(isDeviceTurnRequest(url)).toBe(false);
    });
});
