/**
 * A Brick on its owner's own website, on the bot server. Orbit is asked before any model runs, the reply is reported as
 * the owner's usage, and a request for a person says "received" only once the owner's chat has it. The two public routes
 * take no game token: they check shape only and pass the visitor's own token on to Orbit.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { WebsiteBrickService, type WebsiteKept, type WebsiteSay, WEBSITE_KEPT_MS } from '../server/WebsiteBrickService';
import { registerWebsiteBrickRoutes, visitorAddress } from '../server/websiteBrickRoutes';
import { DELETE_IF_UNCHANGED } from '../server/ComputerEvidenceStore';
import type { WebsiteClaim, WebsiteDelivery, WebsiteHandoffClaim, WebsiteTurnClaimed } from '../server/AdminApiService';

const FILE = '5d0a1c3e-1111-4222-8333-944455556666';
const CLAIMED: WebsiteTurnClaimed = {
    allowed: true,
    turnId: 'turn-0001',
    botId: 'brick-1',
    system: 'You are Lumen.',
    history: [{ from: 'visitor', text: 'Hi' }, { from: 'brick', text: 'Hello.' }],
    message: 'A chemistry tutor?',
    files: [],
    usageUserId: 'owner-uuid',
    credentials: {
        providerId: 'universe-1',
        name: 'Universe AI',
        type: 'openai',
        enabled: true,
        endpoint: 'https://ai.test/v1',
        apiKeyEncrypted: 'iv:tag:data',
        model: 'm1',
        temperature: 0.7,
        maxTokens: 900,
        supportsStreaming: true,
        source: 'universe-ai',
        limits: { replyTokens: 900, messages: 4, readChars: 500, waitSeconds: 7 },
    } as WebsiteTurnClaimed['credentials'],
};
const DELIVERY: WebsiteDelivery = { requestId: 'req-00000001', botId: 'brick-1', matrixUserId: '@owner:test', text: 'A visitor asked for a person.', transactionId: 'website-handoff:req-00000001', attempt: '2026-12-26T10:00:00.000Z', files: [] };

function make(options: { claim?: WebsiteClaim; handoff?: WebsiteHandoffClaim; say?: WebsiteSay | null; answer?: string; error?: string; store?: () => WebsiteKept | null; storeExpected?: () => boolean } = {}) {
    const order: string[] = [];
    const admin = {
        claimWebsiteTurn: vi.fn(async () => (order.push('claim'), options.claim ?? { claim: CLAIMED })),
        finishWebsiteTurn: vi.fn(async (..._args: unknown[]) => void order.push('finish')),
        trackAIUsage: vi.fn(async (..._args: unknown[]) => void order.push('usage')),
        askWebsitePerson: vi.fn(async () => options.handoff ?? ({ handoff: { state: 'deliver', delivery: DELIVERY } } as WebsiteHandoffClaim)),
        reportWebsiteDelivery: vi.fn(async (..._args: unknown[]) => undefined),
        websiteFile: vi.fn(async (): Promise<Buffer | null> => Buffer.from('report')),
        websiteOutbox: vi.fn(async () => ({ handoffs: [DELIVERY], told: [{ botId: 'brick-1', requestId: '1', matrixUserId: '@owner:test', text: 'More replies were added.', transactionId: 'website-more:1' }] })),
        keepWebsiteOwnerTold: vi.fn(async () => undefined),
    };
    const generate = vi.fn(async (..._args: unknown[]) => (order.push('model'), { content: options.answer ?? 'Yes, two.', tokensUsed: 120, latency: 5, usage: { promptTokens: 100, completionTokens: 20 }, ...(options.error ? { error: options.error } : {}) }));
    const providers = { getOrCreateProvider: vi.fn((..._args: unknown[]) => ({ isReady: () => true, generate })) };
    const readFiles = vi.fn(async (text: string) => ({ text: `${text}\n[school report]`, images: [] as string[] }));
    const say = options.say === undefined ? vi.fn(async (..._args: Parameters<WebsiteSay>) => ({ ok: true as const, eventId: '$1' })) : options.say;
    const service = new WebsiteBrickService(admin as never, { say, readFiles, providers: providers as never, ...(options.store ? { store: options.store } : {}), ...(options.storeExpected ? { storeExpected: options.storeExpected } : {}) });
    return { admin, generate, providers, readFiles, say, service, order };
}

const ask = (overrides: Record<string, unknown> = {}) => ({ key: 'pub_abcdefgh1234', token: 't'.repeat(43), turnId: 'turn-0001', message: 'A chemistry tutor?', files: [], ip: '203.0.113.1', ...overrides });
const person = (overrides: Record<string, unknown> = {}) => ({ key: 'pub_abcdefgh1234', token: 't'.repeat(43), requestId: 'req-00000001', question: 'Which level?', email: '', includeChat: false, files: [], ip: '203.0.113.1', ...overrides });

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('A website visitor gets a reply', () => {
    it("asks Orbit first, runs only what Orbit handed over, reports it as the owner's usage, then keeps the words", async () => {
        const { service, admin, generate, order } = make();
        expect(await service.reply(ask())).toEqual({ status: 200, body: { reply: 'Yes, two.' } });
        expect(order).toEqual(['claim', 'model', 'usage', 'finish']);
        const [system, turn, , tools] = generate.mock.calls[0];
        expect(system).toBe('You are Lumen.');
        expect(turn).toBe('The chat so far:\nVisitor: Hi\nYou: Hello.\n\nThe visitor now writes:\nA chemistry tutor?');
        expect(tools).toBeUndefined();
        expect(admin.trackAIUsage).toHaveBeenCalledWith(expect.objectContaining({ botId: 'brick-1', providerId: 'universe-1', channel: 'website', userId: 'owner-uuid', isGuest: false, tokensUsed: 120 }));
        expect(admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', { failed: false, text: 'Yes, two.', called: true });
    });

    it("calls a person's own key through the address guard", async () => {
        const own = { ...CLAIMED, credentials: { ...CLAIMED.credentials, source: 'own-key' as const, keyAddressTyped: true } };
        const { service, providers } = make({ claim: { claim: own } });
        await service.reply(ask());
        expect(providers.getOrCreateProvider.mock.calls[0][0]).toMatchObject({ ownKey: { addressTyped: true } });
    });

    it('runs no model when a limit holds, when the try was answered already, or when Orbit says no', async () => {
        for (const [claim, body] of [
            [{ claim: { allowed: false, limit: { kind: 'visitor', resetsAt: null } } }, { limit: { kind: 'visitor', resetsAt: null } }],
            [{ claim: { allowed: false, answered: 'Already said.' } }, { reply: 'Already said.' }],
            [{ claim: { allowed: false, busy: true } }, { busy: true }],
        ] as const) {
            const { service, generate } = make({ claim: claim as WebsiteClaim });
            expect(await service.reply(ask())).toEqual({ status: 200, body });
            expect(generate).not.toHaveBeenCalled();
        }
        const gone = make({ claim: { refused: { status: 404, body: { code: 'chat_gone' } } } });
        expect(await gone.service.reply(ask())).toEqual({ status: 404, body: { code: 'chat_gone' } });
        expect(gone.generate).not.toHaveBeenCalled();
    });

    it('reads the files of this message from the bytes Orbit keeps', async () => {
        const claim = { claim: { ...CLAIMED, files: [{ id: FILE, name: 'school report.pdf', type: 'application/pdf' }] } };
        const { service, readFiles, generate, admin } = make({ claim });
        await service.reply(ask({ files: [FILE] }));
        expect(admin.websiteFile).toHaveBeenCalledWith(FILE);
        expect(readFiles).toHaveBeenCalledWith('A chemistry tutor?', [expect.objectContaining({ url: `https://website-file.invalid/${FILE}/school%20report.pdf`, type: 'application/pdf' })], 500);
        expect(generate.mock.calls[0][1]).toContain('[school report]');
    });

    it('keeps a failed or empty answer counted once the AI was called', async () => {
        for (const options of [{ error: 'provider down', answer: '' }, { answer: '  ' }]) {
            const { service, admin } = make(options);
            expect((await service.reply(ask())).status).toBe(502);
            expect(admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', { failed: true, text: '', called: true });
            expect(admin.trackAIUsage).toHaveBeenCalledWith(expect.objectContaining({ error: true }));
        }
    });

    it('records the usage of a call that ran out of time, with its cost not known', async () => {
        const { service, admin, generate, order } = make();
        generate.mockRejectedValueOnce(new Error('OpenAI request timeout after 7000ms'));
        expect((await service.reply(ask())).status).toBe(502);
        expect(admin.trackAIUsage).toHaveBeenCalledWith(
            expect.objectContaining({ channel: 'website', userId: 'owner-uuid', error: true, price: expect.objectContaining({ costMicros: null, costBasis: 'unknown' }) })
        );
        expect(admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', { failed: true, text: '', called: true });
        expect(order.slice(-2)).toEqual(['usage', 'finish']);
    });

    it('gives back a try that failed before the AI was called', async () => {
        const claim = { claim: { ...CLAIMED, files: [{ id: FILE, name: 'a.pdf', type: 'application/pdf' }] } };
        const { service, admin, generate } = make({ claim });
        admin.websiteFile.mockResolvedValueOnce(null);
        expect((await service.reply(ask({ files: [FILE] }))).status).toBe(502);
        expect(generate).not.toHaveBeenCalled();
        expect(admin.trackAIUsage).not.toHaveBeenCalled();
        expect(admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', { failed: true, text: '', called: false });
    });
});

describe('A reply that stalls, and an Orbit that cannot be told', () => {
    it('ends a call to the AI that runs past the wait, and gives the try back as failed', async () => {
        vi.useFakeTimers();
        try {
            const { service, admin, generate } = make();
            // Headers came and the body never does
            generate.mockImplementation(() => new Promise(() => undefined));
            const answer = service.reply(ask());
            await vi.advanceTimersByTimeAsync(7_000);
            expect((await answer).status).toBe(502);
            expect((generate.mock.calls[0][4] as AbortSignal).aborted).toBe(true);
            expect(admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', { failed: true, text: '', called: true });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps what came of a reply until Orbit has it, without running the model again', async () => {
        const { service, admin, generate } = make({ say: null });
        admin.finishWebsiteTurn.mockResolvedValueOnce(false as never).mockResolvedValueOnce(false as never);
        expect((await service.reply(ask())).status).toBe(200);
        await service.tick();
        await service.tick();
        await service.tick();
        expect(admin.finishWebsiteTurn.mock.calls).toEqual(Array(3).fill(['turn-0001', { failed: false, text: 'Yes, two.', called: true }]));
        expect(generate).toHaveBeenCalledTimes(1);
    });
});

describe('What Orbit did not take is sent again', () => {
    function sharedStore(): WebsiteKept & { kept: Map<string, Map<string, string>>; expiry: Map<string, number> } {
        const kept = new Map<string, Map<string, string>>();
        const of = (key: string) => kept.get(key) ?? kept.set(key, new Map()).get(key)!;
        const expiry = new Map<string, number>();
        return {
            kept,
            expiry,
            hGetAll: async (key) => Object.fromEntries(of(key)),
            eval: async (script, { keys: [key], arguments: args }) => {
                const [field, value, seconds] = args;
                if (script === DELETE_IF_UNCHANGED) {
                    let removed = 0;
                    for (let i = 0; i < args.length; i += 2) if (of(key).get(args[i]) === args[i + 1]) removed += Number(of(key).delete(args[i]));
                    return removed;
                }
                of(key).set(field, value);
                expiry.set(key, Number(seconds));
            },
            hDel: async (key, field) => of(key).delete(field),
        };
    }

    it('survives a restart: the next server sends what the last one could not, and forgets it once taken', async () => {
        const store = sharedStore();
        const before = make({ store: () => store });
        before.admin.trackAIUsage.mockResolvedValue(false as never);
        before.admin.finishWebsiteTurn.mockResolvedValue(false as never);
        await before.service.reply(ask());
        await before.service.stop(100);
        expect(store.kept.get('website:unreported')?.size).toBe(1);
        expect(store.kept.get('website:unclosed')?.size).toBe(1);
        // Never kept for good: the list goes when nothing more is written to it
        expect(store.expiry.get('website:unreported')).toBe(WEBSITE_KEPT_MS / 1000);
        expect(store.expiry.get('website:unclosed')).toBe(WEBSITE_KEPT_MS / 1000);

        const after = make({ store: () => store });
        after.admin.websiteOutbox.mockResolvedValue({ handoffs: [], told: [] });
        await after.service.tick();
        expect(after.admin.trackAIUsage).toHaveBeenCalledWith(before.admin.trackAIUsage.mock.calls[0][0]);
        expect(after.admin.finishWebsiteTurn).toHaveBeenCalledWith(...before.admin.finishWebsiteTurn.mock.calls[0]);
        expect(store.kept.get('website:unreported')?.size).toBe(0);
        expect(store.kept.get('website:unclosed')?.size).toBe(0);
    });

    it('leaves a call it was stopped in the middle of to be counted and closed, once its time is up', async () => {
        const store = sharedStore();
        const dying = make({ store: () => store });
        dying.generate.mockImplementation((() => new Promise<never>(() => undefined)) as never);
        void dying.service.reply(ask());
        await vi.waitFor(() => expect(dying.generate).toHaveBeenCalled());

        let now = new Date();
        const next = new WebsiteBrickService(dying.admin as never, { say: null, readFiles: dying.readFiles, providers: dying.providers as never, store: () => store, clock: () => now });
        await next.tick();
        // The answer may still be on its way
        expect(dying.admin.finishWebsiteTurn).not.toHaveBeenCalled();
        expect(dying.admin.trackAIUsage).not.toHaveBeenCalled();
        now = new Date(now.getTime() + 10 * 60_000);
        await next.tick();
        expect(dying.admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', expect.objectContaining({ failed: true, called: true, text: '' }));
        expect(dying.admin.trackAIUsage).toHaveBeenCalledWith(expect.objectContaining({ error: true, tokensUsed: 0, channel: 'website', eventId: expect.stringMatching(/^web:/) }));
        expect(store.kept.get('website:unclosed')?.size).toBe(0);
    });

    it('drops what is older than it keeps anything, without sending it', async () => {
        const store = sharedStore();
        const before = make({ store: () => store });
        before.admin.trackAIUsage.mockResolvedValue(false as never);
        before.admin.finishWebsiteTurn.mockResolvedValue(false as never);
        await before.service.reply(ask());
        before.admin.trackAIUsage.mockClear();
        before.admin.finishWebsiteTurn.mockClear();
        const later = new Date(Date.now() + WEBSITE_KEPT_MS + 1000);
        const after = new WebsiteBrickService(before.admin as never, { say: null, readFiles: before.readFiles, providers: before.providers as never, store: () => store, clock: () => later });
        await after.tick();
        expect(before.admin.trackAIUsage).not.toHaveBeenCalled();
        expect(before.admin.finishWebsiteTurn).not.toHaveBeenCalled();
        const said = vi.mocked(console.warn).mock.calls.filter(([line]) => String(line).includes('Gave up on'));
        expect(said).toHaveLength(2);
        expect(JSON.stringify(said)).not.toContain('Yes, two.');
        expect(store.kept.get('website:unreported')?.size).toBe(0);
        expect(store.kept.get('website:unclosed')?.size).toBe(0);
    });

    it('takes no new turn once it is stopping', async () => {
        const { service, admin } = make();
        await service.stop(100);
        expect(await service.reply(ask())).toEqual({ status: 200, body: { busy: true } });
        expect(admin.claimWebsiteTurn).not.toHaveBeenCalled();
    });

    it('waits for the reply under way before it stops, and a store that is silent holds nothing up', async () => {
        const silent = { hGetAll: () => new Promise<never>(() => undefined), eval: () => new Promise<never>(() => undefined), hDel: () => new Promise<never>(() => undefined) };
        const { service, admin } = make({ store: () => silent });
        const answered = service.reply(ask());
        await service.stop(10_000);
        expect(admin.finishWebsiteTurn).toHaveBeenCalled();
        expect((await answered).status).toBe(502);
    }, 15_000);

    it('keeps a usage report under one id until Orbit has it', async () => {
        const { service, admin, generate } = make();
        admin.trackAIUsage.mockResolvedValueOnce(false as never);
        expect((await service.reply(ask())).status).toBe(200);
        admin.websiteOutbox.mockResolvedValue({ handoffs: [], told: [] });
        await service.tick();
        await service.tick();
        expect(admin.trackAIUsage).toHaveBeenCalledTimes(2);
        const [first, again] = admin.trackAIUsage.mock.calls.map((call) => call[0] as { eventId: string; timestamp: string });
        expect(first.eventId).toMatch(/^web:/);
        expect(again).toEqual(first);
        expect(generate).toHaveBeenCalledTimes(1);
    });

    it('names the usage report after the attempt', async () => {
        const { service, admin } = make({ claim: { claim: { ...CLAIMED, attempt: 'a1' } } });
        await service.reply(ask());
        expect(admin.trackAIUsage).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'web:a1' }));
    });

    it('closes each attempt by its own name, and one that keeps failing does not hold the others back', async () => {
        const { service, admin } = make();
        admin.websiteOutbox.mockResolvedValue({ handoffs: [], told: [] });
        admin.finishWebsiteTurn.mockResolvedValue(false as never);
        admin.claimWebsiteTurn.mockResolvedValueOnce({ claim: { ...CLAIMED, attempt: 'a1' } });
        await service.reply(ask());
        admin.claimWebsiteTurn.mockResolvedValueOnce({ claim: { ...CLAIMED, attempt: 'a2' } });
        await service.reply(ask());
        admin.finishWebsiteTurn.mockClear();
        admin.finishWebsiteTurn.mockImplementation((async (_turnId: string, result: { attempt?: string }) => result.attempt !== 'a1') as never);
        await service.tick();
        await service.tick();
        expect(admin.finishWebsiteTurn.mock.calls.map((call) => (call[1] as { attempt: string }).attempt)).toEqual(['a1', 'a2', 'a1']);
    });

    it.each([
        ['is away', () => null],
        [
            'refuses the write',
            () => {
                const store = sharedStore();
                return { ...store, eval: async (...call: Parameters<WebsiteKept['eval']>) => (call[0] === DELETE_IF_UNCHANGED ? store.eval(...call) : Promise.reject(new Error('OOM'))) };
            },
        ],
    ])('makes no call while the shared store %s, and the try does not count', async (_why, store) => {
        const there = store();
        const { service, admin, generate } = make({ store: () => there });
        expect((await service.reply(ask())).status).toBe(502);
        expect(generate).not.toHaveBeenCalled();
        expect(admin.trackAIUsage).not.toHaveBeenCalled();
        expect(admin.finishWebsiteTurn).toHaveBeenCalledWith('turn-0001', { failed: true, text: '', called: false });
    });

    it('answers as usual where the server has no shared store at all', async () => {
        const { service, generate } = make({ store: () => null, storeExpected: () => false });
        expect(await service.reply(ask())).toEqual({ status: 200, body: { reply: 'Yes, two.' } });
        expect(generate).toHaveBeenCalledTimes(1);
    });

    it('leaves no record of the start behind when the last write failed and Orbit took the reply', async () => {
        const store = sharedStore();
        let full = false;
        const filling: WebsiteKept = { ...store, eval: async (script, options) => (full && script !== DELETE_IF_UNCHANGED ? Promise.reject(new Error('OOM')) : store.eval(script, options)) };
        const { service, generate } = make({ store: () => filling });
        generate.mockImplementationOnce(async () => {
            full = true;
            return { content: 'Yes, two.', tokensUsed: 120, latency: 5, usage: { promptTokens: 100, completionTokens: 20 } };
        });
        expect((await service.reply(ask())).status).toBe(200);
        expect(store.kept.get('website:unclosed')?.size).toBe(0);
        expect(store.kept.get('website:unreported')?.size).toBe(0);
    });

    it('holds no more than a set amount of what no shared store has taken', async () => {
        const { service, admin } = make({ storeExpected: () => false });
        admin.websiteOutbox.mockResolvedValue({ handoffs: [], told: [] });
        admin.trackAIUsage.mockResolvedValue(false as never);
        for (let i = 0; i < 5003; i++) await service.reply(ask());
        const ids = admin.trackAIUsage.mock.calls.map((call) => (call[0] as { eventId: string }).eventId);
        admin.trackAIUsage.mockClear();
        admin.trackAIUsage.mockResolvedValue(true as never);
        await service.tick();
        expect(admin.trackAIUsage).toHaveBeenCalledTimes(5000);
        expect((admin.trackAIUsage.mock.calls[0][0] as { eventId: string }).eventId).toBe(ids[3]);
    });

    it('removes only what Orbit took: a newer record under the same name stays', async () => {
        const store = sharedStore();
        const { service, admin } = make({ store: () => store });
        admin.finishWebsiteTurn.mockImplementationOnce((async () => {
            store.kept.get('website:unclosed')!.set('turn-0001', 'newer');
            return true;
        }) as never);
        await service.reply(ask());
        expect(store.kept.get('website:unclosed')?.get('turn-0001')).toBe('newer');
        expect(store.kept.get('website:unreported')?.size).toBe(0);
    });

    it('gives up nothing for being one past what memory holds', async () => {
        const store = sharedStore();
        const { service, admin } = make({ store: () => store });
        admin.websiteOutbox.mockResolvedValue({ handoffs: [], told: [] });
        admin.trackAIUsage.mockResolvedValue(false as never);
        let turn = 0;
        admin.claimWebsiteTurn.mockImplementation((async () => ({ claim: { ...CLAIMED, turnId: `turn-${String(turn++).padStart(4, '0')}` } })) as never);
        for (let i = 0; i < 501; i++) await service.reply(ask());
        expect(store.kept.get('website:unreported')?.size).toBe(501);
        const first = (admin.trackAIUsage.mock.calls[0][0] as { eventId: string }).eventId;
        admin.trackAIUsage.mockClear();
        admin.trackAIUsage.mockResolvedValue(true as never);
        await service.tick();
        await service.tick();
        expect(admin.trackAIUsage.mock.calls.map((call) => (call[0] as { eventId: string }).eventId)).toContain(first);
        expect(store.kept.get('website:unreported')?.size).toBe(0);
    });

    it('keeps which files are in the chat over a restart, and sends them again to a chat that does not have them', async () => {
        const store = sharedStore();
        const delivery = { ...DELIVERY, files: [{ id: FILE, name: 'a.pdf', type: 'application/pdf' }] };
        const skipped: boolean[] = [];
        let room = '!first';
        const say = vi.fn(async (...args: Parameters<WebsiteSay>) => {
            for (const file of args[4]?.files ?? []) {
                skipped.push(Boolean(file.alreadyIn?.(room)));
                if (!file.alreadyIn?.(room)) await file.delivered(room);
            }
            return { ok: true as const, eventId: '$1' };
        });
        const options = { say, store: () => store, handoff: { handoff: { state: 'deliver' as const, delivery } } };
        // A server of its own each time, as after a restart; Orbit hears what became of the request only the third time
        const attempt = async (heard: boolean) => {
            const server = make(options);
            if (!heard) server.admin.reportWebsiteDelivery.mockRejectedValue(new Error('down'));
            await server.service.handoff(person());
        };
        await attempt(false);
        await attempt(false);
        room = '!second';
        await attempt(true);
        expect(skipped).toEqual([false, true, false]);
        expect(store.kept.get('website:arrived')?.size).toBe(0);
    });

    it('neither fetches nor misses a file that already reached the chat', async () => {
        const files = [{ id: FILE, name: 'a.pdf', type: 'application/pdf' }];
        const delivery = { ...DELIVERY, files };
        const skipped: boolean[] = [];
        const say = vi.fn(async (...args: Parameters<WebsiteSay>) => {
            for (const file of args[4]?.files ?? []) {
                skipped.push(Boolean(file.alreadyIn?.('!room')));
                await file.delivered('!room');
            }
            return { ok: true as const, eventId: '$1' };
        });
        const { service, admin } = make({ say, handoff: { handoff: { state: 'deliver', delivery } } });
        admin.reportWebsiteDelivery.mockRejectedValueOnce(new Error('down'));
        expect(await service.handoff(person())).toEqual({ status: 200, body: { state: 'pending' } });
        expect(await service.handoff(person())).toEqual({ status: 200, body: { state: 'received' } });
        expect(skipped).toEqual([false, true]);
    });
});

describe('Talk to a person', () => {
    it('tells the owner once when a file of the request will never arrive', async () => {
        const say = vi.fn(async (..._args: Parameters<WebsiteSay>) => ({ ok: true as const, eventId: '$1', files: { attached: [], missed: [{ id: FILE, name: 'report.pdf', again: false }] } }));
        const { service } = make({ say });
        expect(await service.handoff(person())).toEqual({ status: 200, body: { state: 'received' } });
        expect(say).toHaveBeenLastCalledWith('brick-1', '@owner:test', 'report.pdf didn’t come through. Their chat asks them to add it again.', `${DELIVERY.transactionId}:missed`);
        expect(say).toHaveBeenCalledTimes(2);
    });

    it("says received only when the owner's chat has it", async () => {
        const { service, admin, say } = make();
        expect(await service.handoff(person())).toEqual({ status: 200, body: { state: 'received' } });
        expect(say).toHaveBeenCalledWith('brick-1', '@owner:test', DELIVERY.text, DELIVERY.transactionId, { files: [] });
        expect(admin.reportWebsiteDelivery).toHaveBeenCalledWith('req-00000001', { outcome: 'sent', attempt: DELIVERY.attempt, eventId: '$1' });
    });

    it.each([
        [{ ok: false, reason: 'no_chat' }, 'refused'],
        [{ ok: false, reason: 'not_allowed' }, 'refused'],
        [{ ok: false, reason: 'unsure' }, 'pending'],
        [{ ok: true, eventId: '$1', files: { attached: [], missed: [{ id: FILE, name: 'a', again: true }] } }, 'pending'],
    ] as const)('answers %o as %s', async (spoke, state) => {
        const { service } = make({ say: vi.fn(async () => spoke as never) });
        expect(await service.handoff(person())).toEqual({ status: 200, body: { state } });
    });

    it('is turned down where this server has no direct messages, and not sure when Orbit cannot say', async () => {
        const off = make({ say: null });
        expect(await off.service.handoff(person())).toEqual({ status: 200, body: { state: 'refused' } });
        const down = make();
        down.admin.askWebsitePerson.mockRejectedValueOnce(new Error('down'));
        expect(await down.service.handoff(person())).toEqual({ status: 502, body: { state: 'pending' } });
    });

    it('sends what was left waiting, and tells the owner once that replies were added', async () => {
        const { service, admin, say } = make();
        await service.tick();
        expect(say).toHaveBeenCalledTimes(2);
        expect(admin.reportWebsiteDelivery).toHaveBeenCalledWith('req-00000001', { outcome: 'sent', attempt: DELIVERY.attempt, eventId: '$1' });
        expect(admin.keepWebsiteOwnerTold).toHaveBeenCalledWith('brick-1', '1');
    });
});

describe('the public routes', () => {
    let server: Server;
    let base = '';
    const reply = vi.fn(async (_ask: unknown) => ({ status: 200, body: { reply: 'ok' } }));
    const handoff = vi.fn(async (_ask: unknown) => ({ status: 200, body: { state: 'received' } }));
    let on = true;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        registerWebsiteBrickRoutes(app, () => (on ? ({ reply, handoff } as never) : null));
        server = app.listen(0);
        await new Promise((done) => server.once('listening', done));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/website-brick`;
    });
    afterAll(() => void server.close());

    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    it('passes a message on with the address the proxy saw, not one the visitor wrote', async () => {
        const { ip: _ip, ...body } = ask();
        expect((await post('/reply', body, { 'x-forwarded-for': '9.9.9.9, 203.0.113.7' })).status).toBe(200);
        expect(reply).toHaveBeenLastCalledWith(expect.objectContaining({ ip: '203.0.113.7' }));
        expect(visitorAddress({ headers: {}, socket: { remoteAddress: '198.51.100.2' } as never })).toBe('198.51.100.2');
        // Someone connecting from outside this server's network writes no address of their own
        const forged = { 'x-forwarded-for': '9.9.9.9' };
        expect(visitorAddress({ headers: forged, socket: { remoteAddress: '198.51.100.2' } as never })).toBe('198.51.100.2');
        for (const proxy of ['::1', '10.0.1.5', '172.18.0.3', '::ffff:172.18.0.3', '192.168.1.2', 'fd00::7']) {
            expect(visitorAddress({ headers: forged, socket: { remoteAddress: proxy } as never })).toBe('9.9.9.9');
        }
    });

    it('takes nothing that is not a message or a request, and ticks nothing on its own', async () => {
        const { ip: _ip, ...body } = ask();
        for (const wrong of [{ ...body, key: 'nope' }, { ...body, message: ' ' }, { ...body, files: ['https://elsewhere.test/a'] }, {}]) {
            expect((await post('/reply', wrong)).status).toBe(400);
        }
        expect((await post('/handoff', { ...person(), question: '' })).status).toBe(400);
        const { includeChat: _includeChat, ...untold } = person();
        await post('/handoff', untold);
        expect(handoff).toHaveBeenLastCalledWith(expect.objectContaining({ includeChat: false, files: [] }));
    });

    it('says it is not available where the server has no website Brick', async () => {
        on = false;
        expect((await post('/reply', ask())).status).toBe(503);
        on = true;
    });

    it('says which file will not get there, to Orbit and to the owner', async () => {
        const delivery = { ...DELIVERY, files: [{ id: 'f-1', name: 'order-list.pdf', type: 'application/pdf' }, { id: 'f-2', name: 'photo.png', type: 'image/png' }] };
        const say = vi.fn(async (..._args: unknown[]) => (say.mock.calls.length === 1 ? { ok: true as const, eventId: '$1', files: { attached: ['f-1'], missed: [{ id: 'f-2', name: 'photo.png', again: false, tooBig: true }] } } : { ok: true as const, eventId: '$2' }));
        const { service, admin } = make({ say: say as never, handoff: { handoff: { state: 'deliver', delivery } } });
        expect(await service.handoff(person())).toEqual({ status: 200, body: { state: 'received' } });
        expect(say.mock.calls[1][2]).toBe('photo.png didn’t come through. Their chat asks them to add it again.');
        expect(admin.reportWebsiteDelivery).toHaveBeenCalledWith('req-00000001', { outcome: 'sent', attempt: DELIVERY.attempt, eventId: '$1', missed: [{ id: 'f-2', why: 'too_big' }] });
    });
});
