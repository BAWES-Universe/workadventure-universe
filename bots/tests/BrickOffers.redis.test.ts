import { randomUUID } from 'crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisOffers } from '../ai/BrickCheckChat';

/** The claim of an offer on a real Redis: made once for every server, whichever asks first, and replayed with no second claim. */
const URL = process.env.BOTS_TEST_REDIS_URL;
describe.runIf(!!URL)('an offer is made once for every server (a real Redis)', () => {
    const client = createClient({ url: URL });
    const used: string[] = [];
    beforeAll(async () => {
        await client.connect();
    });
    afterAll(async () => {
        if (used.length) await client.del(used);
        await client.quit();
    });

    it('lets one of two servers claim the offer, then nobody, with an end to the key', async () => {
        const event = `$offer-${randomUUID()}`;
        used.push(`brick:offer:${event}`);
        const one = new RedisOffers(() => client as never);
        const other = new RedisOffers(() => client as never);
        expect(await one.claim(event)).toBe(true);
        expect(await other.claim(event)).toBe(false);
        expect(await one.claim(event)).toBe(false);
        const ttl = await client.ttl(`brick:offer:${event}`);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(24 * 60 * 60);
    });

    it('does not let a claim after the first start the end of the key again', async () => {
        const event = `$offer-${randomUUID()}`;
        used.push(`brick:offer:${event}`);
        const store = new RedisOffers(() => client as never);
        await store.claim(event);
        await client.expire(`brick:offer:${event}`, 100);
        expect(await store.claim(event)).toBe(false);
        expect(await client.ttl(`brick:offer:${event}`)).toBeLessThanOrEqual(100);
    });

    it('gives each offer event its own claim', async () => {
        const events = [`$offer-${randomUUID()}`, `$offer-${randomUUID()}`];
        for (const event of events) used.push(`brick:offer:${event}`);
        const store = new RedisOffers(() => client as never);
        expect(await Promise.all(events.map((event) => store.claim(event)))).toEqual([true, true]);
    });
});
