import { describe, expect, it } from 'vitest';
import { AdminApiService } from '../server/AdminApiService';

describe("Orbit's addresses for share links (10 Dec)", () => {
    it('is the address the bot server calls, and the one share links are built with when it is given and differs', () => {
        expect(new AdminApiService('https://orbit.example', 't').orbitUrls({})).toEqual(['https://orbit.example']);
        expect(new AdminApiService('http://admin:3000', 't').orbitUrls({ ADMIN_URL: 'https://orbit.example' })).toEqual(['http://admin:3000', 'https://orbit.example']);
        expect(new AdminApiService('https://orbit.example', 't').orbitUrls({ ADMIN_URL: 'https://orbit.example' })).toEqual(['https://orbit.example']);
        expect(new AdminApiService('https://orbit.example', 't').orbitUrls({ ADMIN_URL: '  ' })).toEqual(['https://orbit.example']);
    });
});
