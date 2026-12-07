/**
 * Reply cards in AIService: the show_cards tool is offered only in a Brick's direct message and only while BOT_REPLY_CARDS_ENABLED=true,
 * a call ends the turn with the reply as its line (no second model call), and nothing else it could do is allowed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService, sharedLineOf } from '../ai/AIService';
import type { PendingCards } from '../ai/ReplyCards';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

const lamps = {
    kind: 'shortlist',
    title: '2 desk lamps',
    items: [
        { title: 'Lumo Fold Lamp', source: 'Lumo Store', link: 'https://lumo-store.example/fold' },
        { title: 'Mush Mini', link: 'https://atelier-home.example/mush' },
    ],
};
const args = { pieces: [{ text: 'Two lamps to look at.' }, { card: lamps }] };

function serviceWithMemory() {
    const memory: { pendingCards?: PendingCards; dmRoomId: string } = { dmRoomId: '!room:chat' };
    const service = new AIService({ getMemory: () => memory } as never, null!, '');
    const findAll = vi.fn(async (items: unknown[]) => items.map(() => ({ miss: 'no_link' as const })));
    (service as unknown as { cardPictures: unknown }).cardPictures = { findAll };
    return { service, memory, findAll };
}

const names = (tools: Array<{ function: { name: string } }>) => tools.map((tool) => tool.function.name);
const offered = async (service: AIService, channel: 'dm' | 'world' = 'dm', botClient?: unknown) =>
    names((await service['buildTools']('b1', botClient as never, undefined, channel, undefined, { signedIn: true, identifier: 'u-1' } as never)).tools);

describe('is show_cards offered', () => {
    it('no, while the switch is off (the default)', async () => {
        const { service } = serviceWithMemory();
        expect(await offered(service)).not.toContain('show_cards');
    });

    it('yes, in a direct message with the switch on', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const { service } = serviceWithMemory();
        expect(await offered(service)).toContain('show_cards');
    });

    it('no, in a bubble in a room, whatever the switch says', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const { service } = serviceWithMemory();
        expect(await offered(service, 'world', { getAllPeople: () => [] })).not.toContain('show_cards');
        expect(await offered(service, 'world')).not.toContain('show_cards');
    });
});

describe('a call to show_cards', () => {
    const call = (service: AIService, input: object = args, extra: Array<{ id: string; name: string; arguments: string }> = []) =>
        service['executeToolCalls'](
            [{ id: 'c1', name: 'show_cards', arguments: JSON.stringify(input) }, ...extra],
            undefined,
            undefined,
            new Map(),
            undefined,
            undefined,
            'b1',
            7,
            undefined,
            undefined,
            false,
            undefined,
            undefined,
            undefined,
            false,
            false,
            false,
            undefined,
            'dm'
        );

    it('ends the turn with the reply: the body is the line, the cards wait for the send, and the words are not held for a missing picture', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const { service, memory, findAll } = serviceWithMemory();
        const results = await call(service);
        expect(results[0].result.success).toBe(true);
        expect(sharedLineOf(results)).toContain('Two lamps to look at.');
        expect(sharedLineOf(results)).toBe(memory.pendingCards?.body);
        expect(findAll).toHaveBeenCalledTimes(1);
        expect(memory.pendingCards?.blocks.segments.map((segment) => segment.text).join('')).toBe(memory.pendingCards?.body);
    });

    it('is turned down while the switch is off, even if the model calls it anyway', async () => {
        const { service, memory, findAll } = serviceWithMemory();
        const results = await call(service);
        expect(memory.pendingCards).toBeUndefined();
        expect(findAll).not.toHaveBeenCalled();
        expect(sharedLineOf(results)).toBe('');
    });

    it('is turned down when it is not alone: the other call would be lost when the turn ends', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const { service, memory, findAll } = serviceWithMemory();
        const results = await call(service, args, [{ id: 'c2', name: 'get_people_on_map', arguments: '{}' }]);
        expect(results.find((entry) => entry.name === 'show_cards')?.result.success).toBe(false);
        expect(memory.pendingCards).toBeUndefined();
        expect(findAll).not.toHaveBeenCalled();
    });

    it('is turned down a second time in one reply', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const { service, memory } = serviceWithMemory();
        await call(service);
        const first = memory.pendingCards;
        const again = await call(service);
        expect(again[0].result.success).toBe(false);
        expect(memory.pendingCards).toBe(first);
    });

    it('is told to answer in words when the cards are not valid, and keeps nothing', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const { service, memory, findAll } = serviceWithMemory();
        const results = await call(service, { pieces: [{ card: { kind: 'shortlist', items: [{ title: 'Lamp', link: 'http://insecure.example/x' }] } }] });
        expect(results[0].result.success).toBe(false);
        expect(sharedLineOf(results)).toBe('');
        expect(memory.pendingCards).toBeUndefined();
        expect(findAll).not.toHaveBeenCalled();
    });

    it('is told so when there is no memory for this person to keep the cards in', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const service = new AIService(null as never, null!, '');
        const results = await call(service);
        expect(results[0].result.success).toBe(false);
    });
});

describe('a reply written again', () => {
    const drain = async (service: AIService, isRetry: boolean) => {
        vi.spyOn(service, 'streamBotResponse').mockImplementation(async function* () {
            /* nothing to say: only what happens to the cards before it starts matters */
        });
        const run = [
            'b1', 1, 'hello', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, isRetry,
        ] as unknown as Parameters<AIService['generateBotResponseStream']>;
        for await (const chunk of service.generateBotResponseStream(...run)) void chunk;
    };

    it('drops the cards of the discarded attempt, so the new attempt can show its own', async () => {
        const { service, memory } = serviceWithMemory();
        memory.pendingCards = { body: 'Two lamps to look at.' } as PendingCards;
        expect(memory.pendingCards).toBeDefined();
        await drain(service, true);
        expect(memory.pendingCards).toBeUndefined();
    });

    it('keeps them when it is a first attempt', async () => {
        const { service, memory } = serviceWithMemory();
        memory.pendingCards = { body: 'x' } as PendingCards;
        await drain(service, false);
        expect(memory.pendingCards).toBeDefined();
    });
});

describe('the words of a card reply are never taken for a file to send', () => {
    const withLink = { success: true, sharedLine: 'Photo: https://shop.example/photo.jpg and the list below.' };

    it('queues no attachment for an image link in the words of a show_cards result, and still does for another tool', () => {
        const { service, memory } = serviceWithMemory();
        const held = memory as unknown as { pendingMedia?: Array<{ url: string }> };
        service['preQueueToolResults']([{ id: '1', name: 'show_cards', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia ?? []).toEqual([]);
        service['preQueueToolResults']([{ id: '2', name: 'some_other_tool', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia?.map((entry) => entry.url)).toEqual(['https://shop.example/photo.jpg']);
    });

    it('sends nothing automatically for them either', async () => {
        const { service } = serviceWithMemory();
        const botClient = { sendImage: vi.fn(), sendFile: vi.fn(), sendGallery: vi.fn() };
        await service['autoSendMedia']([{ id: '1', name: 'show_cards', result: withLink }], botClient as never, 'space', new Set(), 'b1', 1);
        for (const send of Object.values(botClient)) expect(send).not.toHaveBeenCalled();
    });
});
