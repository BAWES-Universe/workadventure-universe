import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createMatrixAppServiceRouter, type EventHooks, type MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { serverNow } from '../utils/chatServerClock';
import { createEventInbox, type ClosedEvent, type EventInbox, type InboxEntry, type Recovered } from '../matrix/MatrixEventInbox';

const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as-secret', hsToken: 'hs-secret' };
const event = (id: string): MatrixEvent => ({ type: 'm.room.message', room_id: '!room:matrix.test', sender: '@alice:matrix.test', event_id: id, content: { msgtype: 'm.text', body: 'hi' } });

/** An inbox that has nothing to hand out and has closed these events while it looked. */
const closing = (closed: ClosedEvent[]): EventInbox => ({
    owner: 'one',
    take: async () => false,
    recover: async () => {
        const list: unknown[] = [];
        Object.defineProperty(list, 'closed', { value: closed, enumerable: false });
        return list as Recovered;
    },
});

// CodeRabbit on 27ab3385: a closure the recovery scan reports starts work (the note to the person); shutdown waits for it
describe('the notice of an event given up on, found by the recovery scan, is part of the shutdown drain', () => {
    const setup = (notice: () => Promise<void>) => {
        const onGaveUp = vi.fn(notice);
        const router = createMatrixAppServiceRouter(config, { onEvent: async () => undefined, userExists: async () => true, onGaveUp }, { inbox: closing([{ why: 'tries', eventId: '$a', event: event('$a') }]) });
        return { router, onGaveUp };
    };

    it('settle waits for a notice that is still being sent', async () => {
        let finish: () => void = () => undefined;
        const { router, onGaveUp } = setup(() => new Promise<void>((resolve) => (finish = resolve)));
        await router.recover();
        expect(onGaveUp).toHaveBeenCalledTimes(1);
        let settled: boolean | undefined;
        const waiting = router.settle(5000).then((value) => (settled = value));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(settled).toBeUndefined();
        finish();
        await waiting;
        expect(settled).toBe(true);
    });

    it('a notice that never finishes cannot hold shutdown: settle gives up at its timeout and says the work was not finished', async () => {
        const { router } = setup(() => new Promise<void>(() => undefined));
        await router.recover();
        expect(await router.settle(100)).toBe(false);
    });

    it('a notice that fails is no reason to hold shutdown, and with nothing to report settle is at once true', async () => {
        const failing = setup(async () => {
            throw new Error('chat store down');
        });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await failing.router.recover();
        expect(await failing.router.settle(1000)).toBe(true);
        const idle = createMatrixAppServiceRouter(config, { onEvent: async () => undefined, userExists: async () => true }, { inbox: closing([]) });
        await idle.recover();
        expect(await idle.settle(1000)).toBe(true);
    });
});

// The chat server's clock is read when the transaction arrives: an event's age was fixed when it was sent, so a read made after it waited would put this server far ahead
describe('the chat server’s clock is read as a transaction arrives', () => {
    it('a first event that is slow to be handled moves nothing', async () => {
        const finish: Array<() => void> = [];
        const router = createMatrixAppServiceRouter(config, { onEvent: () => new Promise<void>((resolve) => void finish.push(resolve)), userExists: async () => true });
        const app = express();
        app.use(router);
        const server = await new Promise<import('node:http').Server>((resolve) => {
            const one = app.listen(0, () => resolve(one));
        });
        try {
            const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            // the chat server says it is a minute ahead of this server, then a minute behind it
            const transaction = async (n: number, minutes: number) => {
                const slow = { ...event(`$slow${n}`), origin_server_ts: Date.now() + minutes * 60_000 - 50, unsigned: { age: 50 } };
                const res = await fetch(`${base}/_matrix/app/v1/transactions/clock${n}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' }, body: JSON.stringify({ events: [slow] }) });
                expect(res.status).toBe(200);
                await new Promise((resolve) => setTimeout(resolve, 100));
            };
            // behind: nothing is set back, however often
            for (let n = 1; n <= 5; n++) await transaction(n, -1);
            expect(Date.now() - serverNow()).toBeLessThan(1_000);
            // ahead: set forward, by the reading taken as the transaction arrived and not once it is handled
            await transaction(6, 1);
            const behind = serverNow() - Date.now();
            expect(behind).toBeGreaterThan(59_700);
            expect(behind).toBeLessThanOrEqual(60_000);
            for (const done of finish) done();
            await router.settle(2000);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

// CodeRabbit on 27ab3385: the bridge may hold a failed lookup only for an event the inbox holds; the router says which case it is
describe('the router tells the handler whether the event has a durable inbox entry', () => {
    const deliver = async (inbox: EventInbox | undefined) => {
        const seen: Array<EventHooks | undefined> = [];
        const router = createMatrixAppServiceRouter(config, { onEvent: async (_event, hooks) => void seen.push(hooks), userExists: async () => true }, inbox ? { inbox } : {});
        const app = express();
        app.use(router);
        const server = await new Promise<import('node:http').Server>((resolve) => {
            const one = app.listen(0, () => resolve(one));
        });
        try {
            const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const res = await fetch(`${base}/_matrix/app/v1/transactions/t1`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' }, body: JSON.stringify({ events: [event('$one')] }) });
            expect(res.status).toBe(200);
            await router.settle(2000);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        return seen;
    };

    it('an entry the store holds: durable', async () => {
        const entry: InboxEntry = { paid: async () => undefined, done: async () => undefined, release: async () => 'again', undo: async () => undefined } as never;
        const seen = await deliver({ owner: 'one', take: async () => entry, recover: async () => [] as unknown as Recovered });
        expect(seen).toHaveLength(1);
        expect(seen[0]?.durable).toBe(true);
    });

    it('the store not connected (nothing is kept): not durable, so the bridge never holds the room for it', async () => {
        const seen = await deliver(createEventInbox(() => null));
        expect(seen).toHaveLength(1);
        expect(seen[0]?.durable).toBe(false);
    });

    it('no inbox at all: not durable', async () => {
        const seen = await deliver(undefined);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.durable).toBe(false);
    });
});

// CodeRabbit on a767269a: a give-back the store did not answer goes on after the room chain has ended, and may turn out to be the last try; shutdown waits for it
describe('a give-back that is still being retried is part of the shutdown drain', () => {
    const withRetry = () => {
        let finish: (closed: boolean) => void = () => undefined;
        let retrying: Promise<void> | undefined;
        const onGaveUp = vi.fn(async () => undefined);
        const entry = {
            paid: async () => undefined,
            done: async () => undefined,
            undo: async () => undefined,
            // the store did not answer: the retries go on after this
            release: async (onClosed?: () => void) => {
                retrying = new Promise<void>((resolve) => {
                    finish = (closed) => {
                        if (closed) onClosed?.();
                        resolve();
                    };
                });
                return 'unsure' as const;
            },
            givingBack: () => retrying,
        } as unknown as InboxEntry;
        const inbox: EventInbox = {
            owner: 'one',
            take: async () => false,
            recover: async () => {
                const list = [{ event: event('$a'), entry }];
                Object.defineProperty(list, 'closed', { value: [], enumerable: false });
                return list as unknown as Recovered;
            },
        };
        const router = createMatrixAppServiceRouter(
            config,
            {
                onEvent: async () => {
                    throw new Error('lookup failed');
                },
                userExists: async () => true,
                onGaveUp,
            },
            { inbox }
        );
        return { router, onGaveUp, finish: (closed: boolean) => finish(closed) };
    };

    it('settle waits until the retry has ended, and the failure notice it ends with is made before settle answers', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { router, onGaveUp, finish } = withRetry();
        await router.recover();
        let settled: boolean | undefined;
        const waiting = router.settle(5000).then((value) => (settled = value));
        await new Promise((resolve) => setTimeout(resolve, 80));
        // the chain is over, the give-back is not
        expect(settled).toBeUndefined();
        finish(true);
        await waiting;
        expect(settled).toBe(true);
        expect(onGaveUp).toHaveBeenCalledTimes(1);
        expect(onGaveUp).toHaveBeenCalledWith(expect.objectContaining({ event_id: '$a' }), 'tries');
    });

    it('a retry that never ends cannot hold shutdown beyond its timeout', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { router } = withRetry();
        await router.recover();
        expect(await router.settle(100)).toBe(false);
    });
});

// CodeRabbit on 8f22995a (old thread r4666780280): the answer to Matrix is the commit of the intake
describe('a transaction is answered as kept only once every event is admitted', () => {
    const put = async (inbox: EventInbox, handled: string[]) => {
        const router = createMatrixAppServiceRouter(config, { onEvent: async (one) => void handled.push(one.event_id), userExists: async () => true }, { inbox });
        const app = express();
        app.use(router);
        const server = await new Promise<import('node:http').Server>((resolve) => {
            const one = app.listen(0, () => resolve(one));
        });
        try {
            const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const res = await fetch(`${base}/_matrix/app/v1/transactions/t1`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' }, body: JSON.stringify({ events: [event('$one'), event('$two')] }) });
            await router.settle(1000);
            return res.status;
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    };
    const entryOf = (calls: string[], id: string, admit: () => Promise<void>): InboxEntry =>
        ({ paid: async () => undefined, done: async () => void calls.push(`done ${id}`), undo: async () => void calls.push(`undo ${id}`), release: async () => 'again', admit: async () => (calls.push(`admit ${id}`), admit()) }) as unknown as InboxEntry;

    it('every event is admitted before the answer, and an event another intake still holds open answers 500 and takes back what this transaction took', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const calls: string[] = [];
        const handled: string[] = [];
        const ok = await put({ owner: 'one', recover: async () => [] as unknown as Recovered, take: async (id) => entryOf(calls, id, async () => undefined) }, handled);
        expect(ok).toBe(200);
        expect(calls.filter((line) => line.startsWith('admit'))).toEqual(['admit $one', 'admit $two']);

        const busyCalls: string[] = [];
        const busyHandled: string[] = [];
        const busy = await put({ owner: 'one', recover: async () => [] as unknown as Recovered, take: async (id) => (id === '$two' ? ('busy' as const) : entryOf(busyCalls, id, async () => undefined)) }, busyHandled);
        expect(busy).toBe(500);
        expect(busyCalls).toEqual(['undo $one']);
        expect(busyHandled).toEqual([]);
    });

    it('an admit the store did not confirm: 500, everything taken back, nothing handled', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const calls: string[] = [];
        const handled: string[] = [];
        const status = await put(
            {
                owner: 'one',
                recover: async () => [] as unknown as Recovered,
                take: async (id) =>
                    entryOf(calls, id, async () => {
                        if (id === '$two') throw new Error('store down');
                    }),
            },
            handled
        );
        expect(status).toBe(500);
        expect(calls.filter((line) => line.startsWith('undo')).sort()).toEqual(['undo $one', 'undo $two']);
        expect(handled).toEqual([]);
    });
});

// CodeRabbit on db226c08: a join queued behind a slow event of its room is known at once to a check of who is in the room (a card for one person alone)
describe('the router tells the handler of each event as it is taken in, before it waits behind its room', () => {
    it('a join behind a slow message of the same room is seen at once, and still handled in its order', async () => {
        const steps: string[] = [];
        let finish: () => void = () => undefined;
        const join: MatrixEvent = { type: 'm.room.member', room_id: '!room:matrix.test', sender: '@carol:matrix.test', state_key: '@carol:matrix.test', event_id: '$join', content: { membership: 'join' } };
        const router = createMatrixAppServiceRouter(
            config,
            {
                onEvent: async (one) => {
                    steps.push(`handled ${one.event_id}`);
                    if (one.event_id === '$slow') await new Promise<void>((resolve) => (finish = resolve));
                },
                userExists: async () => true,
                seen: (one) => {
                    steps.push(`seen ${one.event_id}`);
                    // A handler that throws here never stops the event being handled
                    if (one.event_id === '$join') throw new Error('not for the router');
                },
            },
            {}
        );
        const app = express();
        app.use(router);
        const server = await new Promise<import('node:http').Server>((resolve) => {
            const one = app.listen(0, () => resolve(one));
        });
        try {
            const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const put = (txn: string, events: MatrixEvent[]) =>
                fetch(`${base}/_matrix/app/v1/transactions/${txn}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' }, body: JSON.stringify({ events }) });
            expect((await put('t1', [event('$slow')])).status).toBe(200);
            expect((await put('t2', [join])).status).toBe(200);
            await new Promise((resolve) => setTimeout(resolve, 50));
            // The join is seen while the slow message still holds the room, and not handled yet
            expect(steps).toEqual(['seen $slow', 'handled $slow', 'seen $join']);
            finish();
            await router.settle(2000);
            expect(steps).toEqual(['seen $slow', 'handled $slow', 'seen $join', 'handled $join']);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

// Opus L1 on d7fd6b5d: an event the handler was told of with `seen` that this server will not handle is forgotten, so nothing of it is kept waiting
describe('the router tells the handler of an event it saw but will not handle here', () => {
    it('an entry that is no longer this server\'s at its turn (gone) is forgotten and never handled', async () => {
        const steps: string[] = [];
        const join: MatrixEvent = { type: 'm.room.member', room_id: '!room:matrix.test', sender: '@carol:matrix.test', state_key: '@carol:matrix.test', event_id: '$join', content: { membership: 'join' } };
        const entry: InboxEntry = {
            done: async () => undefined,
            release: async () => 'again',
            admit: async () => undefined,
            undo: async () => 'undone',
            paid: async () => undefined,
            turn: async () => 'gone',
        };
        const inbox: EventInbox = { owner: 'one', take: async () => entry, recover: async () => [] as unknown as Recovered };
        const router = createMatrixAppServiceRouter(
            config,
            {
                onEvent: async (one) => void steps.push(`handled ${one.event_id}`),
                userExists: async () => true,
                seen: (one) => void steps.push(`seen ${one.event_id}`),
                forget: (one) => {
                    steps.push(`forgot ${one.event_id}`);
                    throw new Error('never in the way');
                },
            },
            { inbox }
        );
        const app = express();
        app.use(router);
        const server = await new Promise<import('node:http').Server>((resolve) => {
            const one = app.listen(0, () => resolve(one));
        });
        try {
            const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const res = await fetch(`${base}/_matrix/app/v1/transactions/t9`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' }, body: JSON.stringify({ events: [join] }) });
            expect(res.status).toBe(200);
            await router.settle(2000);
            expect(steps).toEqual(['seen $join', 'forgot $join']);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});
