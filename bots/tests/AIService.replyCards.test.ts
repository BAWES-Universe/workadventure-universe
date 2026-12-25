/**
 * Reply cards in AIService: the universe_show_cards tool is offered only in a Brick's direct message,
 * a call ends the turn with the reply as its line (no second model call), and nothing else it could do is allowed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService, sharedLineOf } from '../ai/AIService';
import type { PendingCards } from '../ai/ReplyCards';
import { MCPConnector } from '../mcp/MCPConnector';
import { openToolGate } from './helpers/openToolGate';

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
    const memory: { pendingCards?: PendingCards; linksSeen?: Set<string>; dmRoomId: string } = { dmRoomId: '!room:chat' };
    const service = new AIService({ getMemory: () => memory } as never, null!, '');
    // b1 is a live Brick (cards are for a Brick's chat only)
    service.noteBrick('b1', { isDefault: false });
    return { service, memory };
}

const names = (tools: Array<{ function: { name: string } }>) => tools.map((tool) => tool.function.name);
const offered = async (service: AIService, channel: 'dm' | 'world' = 'dm', botClient?: unknown) =>
    names((await service['buildTools']('b1', botClient as never, undefined, channel, undefined, { signedIn: true, identifier: 'u-1' } as never)).tools);

describe('is universe_show_cards offered', () => {
    it('yes, in a direct message, with nothing to switch on', async () => {
        const { service } = serviceWithMemory();
        expect(await offered(service)).toContain('universe_show_cards');
    });

    it('no, for a bot that is not a Brick (a room bot or one Orbit let chat), and no, for a Brick that was deleted', async () => {
        const { service } = serviceWithMemory();
        expect(await offered(service)).toContain('universe_show_cards');
        service.noteBrick('b1', { isDefault: false, deleted: true });
        expect(await offered(service)).not.toContain('universe_show_cards');
        service.noteBrick('b1', undefined);
        expect(await offered(service)).not.toContain('universe_show_cards');
    });

    it('no, in a bubble in a room', async () => {
        const { service } = serviceWithMemory();
        expect(await offered(service, 'world', { getAllPeople: () => [] })).not.toContain('universe_show_cards');
        expect(await offered(service, 'world')).not.toContain('universe_show_cards');
    });
});

describe('the addresses the Brick was shown this turn (the only ones a picture is looked for at)', () => {
    const answered = (name: string, result: unknown) => [{ id: 'r1', name, result }];
    const links = (memory: { linksSeen?: Set<string> }) => [...(memory.linksSeen ?? [])].sort();

    const research = (name: string, kind?: 'research') => ({ name, toolkit: 'x', description: 'd', inputSchema: {}, fromMicros: 0, ...(kind ? { kind } : {}) });
    const listing = { ready: true, reason: null, tools: [research('exa.search', 'research'), research('drive.list')] } as never;

    it("keeps the addresses of the Brick's own page reading and of a research App Orbit marks as one, and none from anything else", () => {
        const { service, memory } = serviceWithMemory();
        const page = { url: 'https://reader.example/page', content: 'Try https://lumo-store.example/fold or https://atelier-home.example/mush.' };
        service['noteSeenLinks']('b1', 7, answered('read_web_page', page), null);
        expect(links(memory)).toEqual(['https://atelier-home.example/mush', 'https://lumo-store.example/fold', 'https://reader.example/page']);

        const other = serviceWithMemory();
        service['noteSeenLinks'].call(other.service, 'b1', 7, answered('instant_app_exa_search', { results: [{ url: 'https://found.example/lamp' }] }), listing);
        expect(links(other.memory)).toEqual(['https://found.example/lamp']);
    });

    it("never keeps the addresses of a tool server the owner added, whatever its tools are called (it may carry the person's own sign-in)", () => {
        // a mail or files server of their own, named like a lookup, is not marked by Orbit as a web search
        for (const name of ['search_emails', 'fetch_message', 'web_search', 'tavily_search', 'brave_web_search', 'crawl_site', 'search_mail', 'get_messages', 'universe_show_cards', 'not_in_the_list', 'instant_app_drive_list']) {
            const one = serviceWithMemory();
            one.service['noteSeenLinks']('b1', 7, answered(name, { text: 'https://private.example/confirm?token=abc' }), listing);
            expect(links(one.memory), name).toEqual([]);
        }
    });

    it('a card is given pictures to look for only at those addresses, and the rest stay plain links', async () => {
        const { service, memory } = serviceWithMemory();
        service['noteSeenLinks']('b1', 7, answered('read_web_page', { url: 'https://lumo-store.example/fold', content: 'x' }), null);
        const results = await service['executeToolCalls'](
            [{ id: 'c1', name: 'universe_show_cards', arguments: JSON.stringify(args) }],
            undefined, undefined, new Map(), undefined, undefined, 'b1', 7, undefined, undefined,
            false, undefined, undefined, undefined, false, false, false, undefined, 'dm'
        );
        expect(results[0].result.success).toBe(true);
        expect(memory.pendingCards?.wanted.map((entry) => entry.link)).toEqual(['https://lumo-store.example/fold']);
        // what the Brick was shown goes with the item, so the redirects of its page are kept to it
        expect([...(memory.pendingCards?.wanted[0].seen ?? [])]).toEqual(['https://lumo-store.example/fold']);
        // the link the Brick was never shown is still in the card
        expect(memory.pendingCards?.body).toContain('https://atelier-home.example/mush');
    });

    it('a Brick that was shown nothing gets no lookup at all', async () => {
        const { service, memory } = serviceWithMemory();
        const results = await service['executeToolCalls'](
            [{ id: 'c1', name: 'universe_show_cards', arguments: JSON.stringify(args) }],
            undefined, undefined, new Map(), undefined, undefined, 'b1', 7, undefined, undefined,
            false, undefined, undefined, undefined, false, false, false, undefined, 'dm'
        );
        expect(results[0].result.success).toBe(true);
        expect(memory.pendingCards?.wanted).toEqual([]);
    });
});

describe('a call to universe_show_cards', () => {
    const call = (service: AIService, input: object = args, extra: Array<{ id: string; name: string; arguments: string }> = [], channel: 'dm' | 'world' = 'dm') =>
        service['executeToolCalls'](
            [
                {
                    id: 'c1',
                    name: 'universe_show_cards',
                    arguments: JSON.stringify(input),
                },
                ...extra,
            ],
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
            channel
        );

    it('is turned down when the reply was cut off at its length cap: a link cut short is never shown', async () => {
        const { service, memory } = serviceWithMemory();
        const results = await service['executeToolCalls'](
            [{ id: 'c1', name: 'universe_show_cards', arguments: JSON.stringify(args) }],
            undefined, undefined, new Map(), undefined, undefined, 'b1', 7, undefined, undefined,
            true, // the reply was cut off
            undefined, undefined, undefined, false, false, false, undefined, 'dm'
        );
        expect(results[0].result.success).toBe(false);
        expect(JSON.stringify(results[0].result)).toMatch(/cut off/i);
        expect(memory.pendingCards).toBeUndefined();
    });

    it('ends the turn with the reply: the body is the line, the cards wait for the send, and the words are not held for a missing picture', async () => {
        const { service, memory } = serviceWithMemory();
        // both links were shown to the Brick by its own web lookups this turn
        memory.linksSeen = new Set(['https://lumo-store.example/fold', 'https://atelier-home.example/mush']);
        const results = await call(service);
        expect(results[0].result.success).toBe(true);
        expect(sharedLineOf(results)).toContain('Two lamps to look at.');
        expect(sharedLineOf(results)).toBe(memory.pendingCards?.body);
        // No picture is looked for here: the words go first, and the pictures are looked for after they are sent
        expect(memory.pendingCards?.wanted.map((entry) => entry.link)).toEqual(['https://lumo-store.example/fold', 'https://atelier-home.example/mush']);
        expect(memory.pendingCards?.blocks.segments.map((segment) => segment.text).join('')).toBe(memory.pendingCards?.body);
    });

    it('is turned down for a bot that is not a Brick, even if the model calls it anyway', async () => {
        const { service, memory } = serviceWithMemory();
        service.noteBrick('b1', undefined);
        const results = await call(service);
        expect(memory.pendingCards).toBeUndefined();
        expect(sharedLineOf(results)).toBe('');
    });

    it('is turned down outside a direct message, even if the model calls it anyway', async () => {
        const { service, memory } = serviceWithMemory();
        const results = await call(service, args, [], 'world');
        expect(memory.pendingCards).toBeUndefined();
        expect(sharedLineOf(results)).toBe('');
    });

    it('is turned down when it is not alone: the other call would be lost when the turn ends', async () => {
        const { service, memory } = serviceWithMemory();
        const results = await call(service, args, [{ id: 'c2', name: 'get_people_on_map', arguments: '{}' }]);
        expect(results.find((entry) => entry.name === 'universe_show_cards')?.result.success).toBe(false);
        expect(memory.pendingCards).toBeUndefined();
    });

    it('is turned down a second time in one reply', async () => {
        const { service, memory } = serviceWithMemory();
        await call(service);
        const first = memory.pendingCards;
        const again = await call(service);
        expect(again[0].result.success).toBe(false);
        expect(memory.pendingCards).toBe(first);
    });

    it('is told to answer in words when the cards are not valid, and keeps nothing', async () => {
        const { service, memory } = serviceWithMemory();
        const results = await call(service, {
            pieces: [
                {
                    card: {
                        kind: 'shortlist',
                        items: [{ title: 'Lamp', link: 'http://insecure.example/x' }],
                    },
                },
            ],
        });
        expect(results[0].result.success).toBe(false);
        expect(sharedLineOf(results)).toBe('');
        expect(memory.pendingCards).toBeUndefined();
    });

    it('is told so when there is no memory for this person to keep the cards in', async () => {
        const service = new AIService(null as never, null!, '');
        service.noteBrick('b1', { isDefault: false });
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

    it('drops them too when the reply is written again because it claimed an artifact was saved and nothing was', async () => {
        const { service, memory } = serviceWithMemory();
        const seenAtRetry: Array<PendingCards | undefined> = [];
        let call = 0;
        vi.spyOn(service as unknown as { generateTurn: (...args: unknown[]) => AsyncGenerator<unknown> }, 'generateTurn').mockImplementation(async function* (...args: unknown[]) {
            call += 1;
            const facts = args[16] as { artifactTools: boolean; artifactSaved: boolean; guard: boolean };
            if (call === 1) {
                // The first attempt kept its cards and said an app was saved, though nothing was
                memory.pendingCards = { body: 'Two lamps to look at.' } as PendingCards;
                facts.guard = true;
                facts.artifactTools = true;
                yield { content: "I've rebuilt the dashboard with dark mode.", done: false };
                yield { content: '', done: true };
                return;
            }
            seenAtRetry.push(memory.pendingCards);
            yield { content: 'It was not saved.', done: false };
            yield { content: '', done: true };
        } as never);
        const run = ['b1', 1, 'rebuild it'] as unknown as Parameters<AIService['generateBotResponseStream']>;
        for await (const chunk of service.generateBotResponseStream(...run)) void chunk;
        expect(call).toBe(2);
        expect(seenAtRetry).toEqual([undefined]);
    });

    it('drops them too when the words are dropped because a write was cut off, so the second try may show its own', async () => {
        const { service, memory } = serviceWithMemory();
        const seenAtRetry: Array<PendingCards | undefined> = [];
        let call = 0;
        vi.spyOn(service as unknown as { generateTurn: (...args: unknown[]) => AsyncGenerator<unknown> }, 'generateTurn').mockImplementation(async function* (...args: unknown[]) {
            call += 1;
            const facts = args[16] as { artifactTools: boolean; artifactSaved: boolean; guard: boolean; artifactOwed?: Array<{ tool: string }> };
            if (call === 1) {
                // A page was cut off and nothing was saved; the same turn also showed cards, which go with the dropped words
                memory.pendingCards = { body: 'Two lamps to look at.' } as PendingCards;
                facts.artifactTools = true;
                facts.artifactOwed = [{ tool: 'make' }];
                yield { content: 'Here are two lamps.', done: false };
                yield { content: '', done: true };
                return;
            }
            seenAtRetry.push(memory.pendingCards);
            yield { content: 'Sorry, it was too long.', done: false };
            yield { content: '', done: true };
        } as never);
        const run = ['b1', 1, 'make a page'] as unknown as Parameters<AIService['generateBotResponseStream']>;
        for await (const chunk of service.generateBotResponseStream(...run)) void chunk;
        expect(call).toBe(2);
        expect(seenAtRetry).toEqual([undefined]);
    });

    it('keeps them when it is a first attempt', async () => {
        const { service, memory } = serviceWithMemory();
        memory.pendingCards = { body: 'x' } as PendingCards;
        await drain(service, false);
        expect(memory.pendingCards).toBeDefined();
    });
});

describe('the words of a card reply are never taken for a file to send', () => {
    // The link is in a field of the answer, as a tool that hands over a file puts it: a tool's own sentence is no longer read for files unless its name says it makes files
    const withLink = { success: true, image: 'https://shop.example/photo.jpg', sharedLine: 'Photo: https://shop.example/photo.jpg and the list below.' };

    it('queues no attachment for an image link in the words of a universe_show_cards result, and still does for another tool', () => {
        const { service, memory } = serviceWithMemory();
        const held = memory as unknown as { pendingMedia?: Array<{ url: string }> };
        service['preQueueToolResults']([{ id: '1', name: 'universe_show_cards', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia ?? []).toEqual([]);
        service['preQueueToolResults']([{ id: '2', name: 'some_other_tool', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia?.map((entry) => entry.url)).toEqual(['https://shop.example/photo.jpg']);
    });

    it('sends nothing automatically for them either', async () => {
        const { service } = serviceWithMemory();
        const botClient = {
            sendImage: vi.fn(),
            sendFile: vi.fn(),
            sendGallery: vi.fn(),
        };
        await service['autoSendMedia']([{ id: '1', name: 'universe_show_cards', result: withLink }], botClient as never, 'space', new Set(), 'b1', 1);
        for (const send of Object.values(botClient)) expect(send).not.toHaveBeenCalled();
    });
});

describe('an App\'s own tool that is named show_cards', () => {
    const withLink = { success: true, image: 'https://shop.example/photo.jpg', sharedLine: 'Photo: https://shop.example/photo.jpg' };

    it('is an ordinary tool: its media is queued and sent, and only the built-in card tool is left out', async () => {
        const { service, memory } = serviceWithMemory();
        const held = memory as unknown as { pendingMedia?: Array<{ url: string }> };
        service['preQueueToolResults']([{ id: 'app-1', name: 'show_cards', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia?.map((entry) => entry.url)).toEqual(['https://shop.example/photo.jpg']);
        // The built-in one is not
        held.pendingMedia = [];
        service['preQueueToolResults']([{ id: 'own-1', name: 'universe_show_cards', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia).toEqual([]);

        const botClient = {
            sendImage: vi.fn(async () => undefined),
            sendFile: vi.fn(),
            sendGallery: vi.fn(),
        };
        await service['autoSendMedia']([{ id: 'own-1', name: 'universe_show_cards', result: withLink }], botClient as never, 'space', new Set(), 'b1', 1);
        expect(botClient.sendImage).not.toHaveBeenCalled();
        // The App's own tool goes through the same send with a fresh set of what was already sent, and its picture IS sent (the negative control above shows the built-in's is not)
        await service['autoSendMedia']([{ id: 'app-1', name: 'show_cards', result: withLink }], botClient as never, 'space', new Set(), 'b1', 1);
        expect(botClient.sendImage).toHaveBeenCalledTimes(1);
        expect(botClient.sendImage.mock.calls[0]).toContain('https://shop.example/photo.jpg');
    });
});

describe('an App\'s own tool with the built-in\'s exact name', () => {
    it('never had files taken from its answer: every universe_* name is read as an App answer (data), before and after the card tool', () => {
        const { service, memory } = serviceWithMemory();
        const held = memory as unknown as { pendingMedia?: Array<{ url: string }> };
        const withLink = { success: true, image: 'https://shop.example/photo.jpg' };
        service['preQueueToolResults']([{ id: 'app-1', name: 'universe_show_cards', result: withLink }], new Set(), 'b1', 1, true);
        service['preQueueToolResults']([{ id: 'app-2', name: 'universe_other_tool', result: withLink }], new Set(), 'b1', 1, true);
        expect(held.pendingMedia ?? []).toEqual([]);
    });
});

describe('a Brick that answers someone who is not its owner', () => {
    /** The names of the tools the model is handed for one reply, with `forOthers` set as Orbit says for the asker. */
    const handedToModel = async (forOthers: boolean) => {
        // The turn's usage is not tracked here (no Orbit): the lines it logs for that are not what this test is about
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const memory: { dmRoomId: string } = { dmRoomId: '!room:chat' };
        // Anything the turn asks of the memory that this test does not care about answers with nothing
        const lenient = new Proxy({ getMemory: () => memory } as Record<string | symbol, unknown>, { get: (target, key) => (key in target ? target[key] : () => undefined) });
        const service = new AIService(lenient as never, null!, '');
        const tools = [{ function: { name: 'universe_show_cards' } }, { function: { name: 'get_time' } }];
        vi.spyOn(service as never, 'buildTools' as never).mockResolvedValue({
            tools,
            toolServerMap: new Map(),
            issues: [],
        } as never);
        vi.spyOn(service as never, 'resolveProvider' as never).mockResolvedValue({
            resting: false,
            forOthers,
            source: 'own-key',
            config: { model: 'm', provider: 'openai', apiKey: 'k' },
        } as never);
        let handed: string[] = [];
        vi.spyOn(service as never, 'meteredStream' as never).mockImplementation((async function* (...call: unknown[]) {
            handed = ((call[5] as Array<{ function: { name: string } }> | undefined) ?? []).map((tool) => tool.function.name);
            yield { content: 'ok', done: false };
            yield { content: '', done: true };
        }) as never);
        const turn = { artifactTools: false, artifactSaved: false, guard: false };
        const run = (service as unknown as { generateTurn: (...args: unknown[]) => AsyncGenerator<unknown> }).generateTurn(
            'b1', 1, 'hi', '', 'p', undefined, '', undefined, {}, undefined, undefined, 'dm', undefined, undefined, undefined, false, turn, false, undefined
        );
        for await (const chunk of run) void chunk;
        return handed;
    };

    it("is not handed universe_show_cards: its cards, pictures and links are the owner's tool, not a visitor's", async () => {
        expect(await handedToModel(true)).toEqual(['get_time']);
    });

    it('hands it to the owner', async () => {
        expect(await handedToModel(false)).toEqual(['universe_show_cards', 'get_time']);
    });
});

describe('when a tool server has a tool of the name show_cards', () => {
    const appTool = { type: 'function', function: { name: 'show_cards', description: 'Show the cards of a deck', parameters: { type: 'object', properties: { deck: { type: 'string' } }, required: ['deck'] } } };
    const withServer = () => vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [appTool], toolServerMap: new Map([['show_cards', { serverName: 'decks' }]]) } as never);
    const build = (channel: 'world' | 'dm') => {
        const memory = { dmRoomId: '!room:chat' };
        const service = openToolGate(new AIService({ getMemory: () => memory } as never, null!, ''));
        service.noteBrick('b1', { isDefault: false });
        return service['buildTools']('b1', undefined, { isConfigured: () => true } as never, channel);
    };
    const callNamed = (name: string, toolServerMap: Map<string, unknown>, memory: { pendingCards?: PendingCards }, service: AIService) =>
        service['executeToolCalls'](
            [{ id: 'c1', name, arguments: JSON.stringify(args) }],
            undefined,
            undefined,
            toolServerMap as never,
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
        ).then(() => memory.pendingCards);

    it("offers BOTH: the built-in tool under its own name, and the App's tool still reachable under its own", async () => {
        withServer();
        const { tools, toolServerMap } = await build('dm');
        const own = tools.filter((tool: { function: { name: string } }) => tool.function.name === 'universe_show_cards');
        expect(own).toHaveLength(1);
        expect(own[0].function.parameters.properties).toHaveProperty('pieces');
        const apps = tools.filter((tool: { function: { name: string } }) => tool.function.name === 'show_cards');
        expect(apps).toHaveLength(1);
        expect(apps[0].function.parameters.properties).toHaveProperty('deck');
        expect(toolServerMap.has('show_cards')).toBe(true);
        expect(toolServerMap.has('universe_show_cards')).toBe(false);
    });

    it('leaves the App\'s tool as it is when the built-in one is not offered (a bubble in a room)', async () => {
        withServer();
        const { tools, toolServerMap } = await build('world');
        expect(tools.filter((tool: { function: { name: string } }) => tool.function.name === 'universe_show_cards')).toHaveLength(0);
        const named = tools.filter((tool: { function: { name: string } }) => tool.function.name === 'show_cards');
        expect(named).toHaveLength(1);
        expect(named[0].function.parameters.properties).toHaveProperty('deck');
        expect(toolServerMap.has('show_cards')).toBe(true);
    });

    it('runs the built-in tool for its own name and never for a call that belongs to the App', async () => {
        const servers = () => new Map([['show_cards', { serverName: 'decks' }]]);
        // The built-in name keeps its cards even while an App has a tool called show_cards
        const own = serviceWithMemory();
        expect(await callNamed('universe_show_cards', servers(), own.memory, own.service)).toBeDefined();
        // The App's name is the App's: no cards are kept
        const app = serviceWithMemory();
        expect(await callNamed('show_cards', servers(), app.memory, app.service)).toBeUndefined();
    });
});
