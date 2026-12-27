import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { HeldSaves, type HeldSavesRedis } from '../memory/HeldSaves';

/** Taking out a held save runs a script in the store, which the stand-in of the other tests cannot prove. */
const URL = process.env.BOTS_TEST_REDIS_URL;
describe.runIf(!!URL)('held saves (a real Redis)', () => {
    const client = createClient({ url: URL });
    const KEY = 'bots:memory:held';
    const botId = `bot-${randomUUID()}`;
    beforeAll(async () => {
        await client.connect();
    });
    afterAll(async () => {
        await client.hDel(KEY, [`${botId}:anna`, `${botId}:ben`]);
        await client.quit();
    });

    it('takes an entry out only while it is as it was read', async () => {
        const held = new HeldSaves(() => client as unknown as HeldSavesRedis, 3000, null);
        const memory = (name: string) => JSON.stringify({ botId, userUuid: name, late: false, known: false, memory: { conversationHistory: [], personalInfo: { facts: [] } } });
        await client.hSet(KEY, `${botId}:anna`, memory('anna'));
        await client.hSet(KEY, `${botId}:ben`, memory('ben'));

        const claims = (await held.take()).filter((save) => save.botId === botId).map((save) => save.claim);
        expect(await client.hGet(KEY, `${botId}:anna`)).toBe(memory('anna'));
        await client.hSet(KEY, `${botId}:ben`, `${memory('ben')} `);
        await held.drop(claims);

        expect(await client.hGet(KEY, `${botId}:anna`)).toBeFalsy();
        expect(await client.hGet(KEY, `${botId}:ben`)).toBe(`${memory('ben')} `);

        // Forgotten: whatever lies there goes
        await held.drop([{ field: `${botId}:ben`, raw: null }]);
        expect(await client.hGet(KEY, `${botId}:ben`)).toBeFalsy();
    });
});
