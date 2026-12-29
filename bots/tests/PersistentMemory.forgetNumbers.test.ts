/**
 * Forgets are numbered by Orbit and every bot server says how far it has heard, so one that another bot server heard and
 * reported still reaches it. No clock is compared with Orbit's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hoisted = vi.hoisted(() => ({
    axios: { get: vi.fn(), post: vi.fn(), isAxiosError: (): boolean => false },
}));
vi.mock('axios', () => ({ default: hoisted.axios, ...hoisted.axios }));

import { PersistentMemory } from '../memory/PersistentMemory';
import { HeldSaves, type HeldSavesRedis } from '../memory/HeldSaves';
import { AdminApiService } from '../server/AdminApiService';
import type { MemoryForgetNotice } from '../memory/ForgetNotice';

const BOT = 'bot-1';
const NUMBER = 7;
const { get, post } = hoisted.axios;

/** One hash, as the shared store keeps it. */
function store() {
    const hash = new Map<string, string>();
    const client: HeldSavesRedis = {
        hGetAll: async () => Object.fromEntries(hash),
        eval: async (_script, { arguments: args }) => {
            for (let at = 0; at < args.length; at += 2) if (args[at + 1] === '' || hash.get(args[at]) === args[at + 1]) hash.delete(args[at]);
            return 1;
        },
        multi: () => {
            const writes: Array<() => void> = [];
            return {
                hSet: (_key: string, field: string, value: string) => writes.push(() => hash.set(field, value)),
                hDel: (_key: string, field: string) => writes.push(() => hash.delete(field)),
                expire: () => undefined,
                exec: async () => writes.forEach((write) => write()),
            };
        },
    };
    return { hash, client, saves: new HeldSaves(() => client) };
}

/** Orbit, as far as these need it: its rows, the number of its newest Forget, and who was forgotten under which. */
const orbit = {
    away: false,
    rows: [] as unknown[],
    heard: 0,
    forgets: [] as { id: string; userUuid: string; number: number; at: number }[],
    saved: [] as Array<Record<string, unknown>>,
    asked: [] as Array<Record<string, number> | undefined>,
};

function answerOf(sent?: Record<string, number>): { forgetsHeard?: number; forget?: MemoryForgetNotice } {
    if (sent?.forgetsHeard === undefined && sent?.forgetsHeldMs === undefined) return {};
    const rows = orbit.forgets.filter((forget) =>
        sent.forgetsHeard === undefined ? forget.at >= Date.now() - sent.forgetsHeldMs : forget.number > sent.forgetsHeard
    );
    return { forgetsHeard: orbit.heard, ...(rows.length ? { forget: { everyone: false, userUuids: rows.map((row) => row.userUuid), rows } } : {}) };
}

function reportForget(userUuid: string): void {
    orbit.heard += 1;
    orbit.forgets.push({
        id: `forget-${orbit.heard}`,
        userUuid,
        number: orbit.heard,
        at: Date.now(),
    });
}

describe('PersistentMemory: numbered Forgets', () => {
    beforeEach(() => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service');
        vi.useFakeTimers();
        Object.assign(orbit, {
            away: false,
            rows: [],
            heard: 0,
            forgets: [],
            saved: [],
            asked: [],
        });
        get.mockImplementation(async (_url: string, config: { params?: Record<string, number> }) => {
            orbit.asked.push(config.params);
            if (orbit.away) throw new Error('Orbit is away');
            return {
                status: 200,
                data: {
                    hidden: true,
                    memories: orbit.rows,
                    ...answerOf(config.params),
                },
            };
        });
        post.mockImplementation(
            async (
                url: string,
                body: {
                    memories?: Array<{
                        userUuid: string;
                        memories: { revision: number };
                    }>;
                } & Record<string, number>
            ) => {
                if (url.endsWith('/forgotten')) return { status: 200, data: {} };
                if (orbit.away) throw new Error('Orbit is away');
                orbit.saved.push(body);
                const rows = (body.memories ?? []).map((one) => ({
                    userUuid: one.userUuid,
                    revision: one.memories.revision,
                    committed: true,
                }));
                return {
                    status: 200,
                    data: { status: 'saved', rows, ...answerOf(body) },
                };
            }
        );
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        get.mockReset();
        post.mockReset();
    });

    const server = () =>
        new PersistentMemory({
            adminApiUrl: 'http://orbit.local',
            immediateSaveEnabled: false,
        });

    async function annaSays(memory: PersistentMemory, line: string): Promise<void> {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, line, 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
    }

    async function stop(memory: PersistentMemory, saves: HeldSaves): Promise<void> {
        const flushing = memory.flushAllPendingSaves();
        await vi.advanceTimersByTimeAsync(10_000);
        await flushing;
        await memory.keepForNextServer(saves);
    }

    /** Its process has ended: nothing it still has to send reaches Orbit. */
    function ended(memory: PersistentMemory): void {
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(false);
        vi.spyOn(memory.getMemoryStorage(), 'loadMemories').mockRejectedValue(new Error('ended'));
    }

    const held = (memory: PersistentMemory) => memory.getMemory(BOT, NUMBER)?.conversationHistory.map((m) => m.message) ?? [];

    it('says how long it has held anything until it has a number, then the number, with every read and save', async () => {
        orbit.away = true;
        const memory = server();
        await memory.loadMemories(BOT).catch(() => undefined);
        await vi.advanceTimersByTimeAsync(31_000);
        // With the longest a request may take to reach Orbit, which counts back from when it arrives
        expect(orbit.asked[0]).toEqual({ forgetsHeldMs: 30_000 });
        expect(orbit.asked.at(-1)!.forgetsHeldMs).toBeGreaterThanOrEqual(60_000);
        orbit.away = false;
        orbit.heard = 4;
        await vi.advanceTimersByTimeAsync(31_000);
        await annaSays(memory, 'I like green tea');
        expect(orbit.saved.at(-1)).toMatchObject({ forgetsHeard: 4 });
        expect(orbit.saved.at(-1)).not.toHaveProperty('forgetsHeldMs');
    });

    it('drops a person another server saw forgotten when a save is answered with it', async () => {
        const memory = server();
        await memory.loadMemories(BOT);
        await annaSays(memory, 'I like green tea');
        reportForget('anna');
        await annaSays(memory, 'and jazz');
        expect(held(memory)).toEqual([]);
        expect(memory.forgetsHeard.of(BOT)).toBe(1);
    });

    it('keeps the row a read hands out with the notice of an earlier Forget of the same person', async () => {
        const first = server();
        await first.loadMemories(BOT);
        await annaSays(first, 'I like jazz');
        const row = (orbit.saved.at(-1) as { memories: unknown[] }).memories[0];
        reportForget('anna');
        // Saved again since the Forget: the row was read after it, and stays
        orbit.rows = [row];
        const next = server();
        await next.loadMemories(BOT);
        expect(next.getMemoryByUserUuid(BOT, 'anna')?.conversationHistory.map((m) => m.message)).toEqual(['I like jazz']);
    });

    it('drops what it holds when the check of a server that saves nothing brings a reported Forget', async () => {
        const memory = server();
        const admin = new AdminApiService();
        Object.assign(admin, {
            adminApiUrl: 'http://orbit.local',
            adminApiToken: 'admin',
        });
        admin.setForgetHandler((bot, notice) => memory.forget(bot, notice));
        admin.setForgetsHeard(memory.forgetsHeard);
        await memory.loadMemories(BOT);
        orbit.away = true;
        await annaSays(memory, 'I like green tea');
        orbit.away = false;
        reportForget('anna');
        await admin.isBotPrivate(BOT, { fresh: true });
        expect(orbit.asked.at(-1)).toEqual({ forgetsHeard: 0 });
        expect(held(memory)).toEqual([]);
        await admin.isBotPrivate(BOT, { fresh: true });
        expect(orbit.asked.at(-1)).toEqual({ forgetsHeard: 1 });
    });

    it('does not use a copy a stopped server left of a person forgotten since, and waits while Orbit cannot say', async () => {
        const { hash, saves } = store();
        const first = server();
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        expect(hash.size).toBe(1);
        // That process has ended. Another server hears the Forget and reports it; the next one starts while Orbit is away
        ended(first);
        reportForget('anna');
        // Long enough ago that the next server's own first look would not reach back to it
        await vi.advanceTimersByTimeAsync(60_000);
        const next = server();
        await next.takeFromLastServer(saves);
        expect(hash.size).toBe(1);
        orbit.saved = [];
        orbit.away = false;
        await vi.advanceTimersByTimeAsync(62_000);
        expect(hash.size).toBe(0);
        expect(orbit.saved).toEqual([]);
        expect(next.getMemoryByUserUuid(BOT, 'anna')).toBeNull();
    });

    it('uses a copy left after its server had heard of the Forget', async () => {
        const { hash, saves } = store();
        reportForget('anna');
        await vi.advanceTimersByTimeAsync(1_000);
        const first = server();
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        ended(first);
        const next = server();
        await next.takeFromLastServer(saves);
        orbit.saved = [];
        orbit.away = false;
        await vi.advanceTimersByTimeAsync(62_000);
        expect(orbit.saved.length).toBeGreaterThan(0);
        expect(hash.size).toBe(0);
    });

    /** A copy of what Anna said, left by a server that had heard `heardAt` Forgets and ended without Orbit. */
    async function leftByFirst(saves: HeldSaves, line: string): Promise<void> {
        const first = server();
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, line);
        await stop(first, saves);
        ended(first);
        orbit.away = false;
        orbit.saved = [];
    }

    /** The next question about Forgets is answered only when told to, with what was true when it was asked. */
    function slowAnswer(): (() => void) & { asked: () => boolean } {
        let answer: (() => void) | undefined;
        const usual = get.getMockImplementation()!;
        get.mockImplementationOnce(async (...args: unknown[]) => {
            const then = await usual(...args);
            await new Promise<void>((resolve) => (answer = resolve));
            return then;
        });
        return Object.assign(() => answer?.(), { asked: () => answer !== undefined });
    }

    it('does not use a left copy of a person forgotten while Orbit was being asked about it', async () => {
        const { hash, saves } = store();
        const next = server();
        await next.takeFromLastServer(saves);
        await next.loadMemories(BOT);
        await leftByFirst(saves, 'I like green tea');
        const answer = slowAnswer();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(answer.asked()).toBe(true);
        expect(hash.size).toBe(1);
        // Asked, not answered: she is forgotten now, and this server hears it with another answer
        reportForget('anna');
        next.forget(BOT, answerOf({ forgetsHeard: 0 }).forget!);
        next.forgetsHeard.raise(BOT, 1);
        answer();
        await vi.advanceTimersByTimeAsync(62_000);
        expect(next.getMemoryByUserUuid(BOT, 'anna')).toBeNull();
        expect(orbit.saved).toEqual([]);
        expect(hash.size).toBe(0);
    });

    it('keeps what was said after a Forget in a left copy whose server heard of it before this one', async () => {
        const { saves } = store();
        const next = server();
        await next.loadMemories(BOT);
        reportForget('anna');
        await vi.advanceTimersByTimeAsync(1_000);
        await leftByFirst(saves, 'I like green tea');
        await next.takeFromLastServer(saves);
        // The check that tells this server of that Forget comes only now
        const told = answerOf(next.forgetsHeard.asked(BOT) as Record<string, number>);
        if (told.forget) next.forget(BOT, told.forget);
        expect(next.getMemoryByUserUuid(BOT, 'anna')?.conversationHistory.map((m) => m.message)).toEqual(['I like green tea']);
    });

    it('does not take what was said since from a current chat for a Forget it asks about again for a left copy', async () => {
        const { hash, saves } = store();
        await leftByFirst(saves, 'I like green tea');
        reportForget('anna');
        // Long enough ago that the next server's first read does not bring it: it only counts as heard
        await vi.advanceTimersByTimeAsync(60_000);
        const next = server();
        await next.loadMemories(BOT);
        await annaSays(next, 'I like jazz');
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(62_000);
        expect(held(next)).toEqual(['I like jazz']);
        expect(hash.size).toBe(0);
    });

    it('leaves what it holds at once when it stops while Orbit does not answer about an older copy', async () => {
        const { hash, client, saves } = store();
        const next = server();
        await next.takeFromLastServer(saves);
        await next.loadMemories(BOT);
        await leftByFirst(saves, 'I like green tea');
        const answer = slowAnswer();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(answer.asked()).toBe(true);
        expect(hash.size).toBe(1);
        orbit.away = true;
        next.setUserUuid(BOT, 9, 'ben', true);
        next.addMessage(BOT, 9, 'I like jazz', 'person', 'bubble');
        let kept = false;
        void next.keepForNextServer(new HeldSaves(() => client)).then(() => (kept = true));
        await vi.advanceTimersByTimeAsync(100);
        expect(kept).toBe(true);
        expect((await new HeldSaves(() => client).take()).map((one) => one.userUuid)).toContain('ben');
        // The older copy stays for the next server, whatever comes back now
        answer();
        await vi.advanceTimersByTimeAsync(100);
        expect((await new HeldSaves(() => client).take()).map((one) => one.userUuid)).toContain('anna');
        expect(next.getMemoryByUserUuid(BOT, 'anna')).toBeNull();
    });

    it('does not keep asking about the copy of a Brick that is gone', async () => {
        const { hash, saves } = store();
        await leftByFirst(saves, 'I like green tea');
        const usual = get.getMockImplementation()!;
        get.mockImplementation(async (url: string, config: unknown) => {
            if (url.endsWith('/privacy')) throw Object.assign(new Error('404'), { response: { status: 404, data: { error: 'Brick not found' } } });
            return usual(url, config);
        });
        hoisted.axios.isAxiosError = () => true;
        const next = server();
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(62_000);
        hoisted.axios.isAxiosError = () => false;
        expect(hash.size).toBe(0);
    });
});
