import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const worker = readFileSync(resolve(__dirname, "../../../../public/service-worker.js"), "utf8");
const jobs = readFileSync(resolve(__dirname, "../../../../public/job-notices.js"), "utf8");
const scope = "https://play.example.test/";
type State = "working" | "needsYou" | "done";
function notice(state: State, sequence: number, tag = "job:a") {
    return {
        title: "Brick",
        body: state,
        tag,
        job: { sequence, state, brickId: "example-brick", chatRoomId: "!test:example.test" },
    };
}

type Card = {
    title: string;
    body: string;
    data: { chatRoomId: string; job?: { sequence: number; state: State } };
    tag: string;
    silent: boolean;
    renotify: boolean;
    close: () => void;
};

class Entry {
    private readonly value: string;
    constructor(value: string) {
        this.value = value;
    }
    json() {
        return Promise.resolve(JSON.parse(this.value) as unknown);
    }
}

// Each boot evaluates both worker scripts anew. Only displayed notifications and CacheStorage survive.
function device(safari = false) {
    const cards = new Map<string, Card>();
    const operations: string[] = [];
    const buckets = new Map<string, Map<string, Entry>>();
    const caches = {
        keys: () => Promise.resolve([...buckets.keys()]),
        delete: (name: string) => Promise.resolve(buckets.delete(name)),
        match: (key: string, { cacheName }: { cacheName: string }) => Promise.resolve(buckets.get(cacheName)?.get(key)),
        open: (name: string) => {
            const entries = buckets.get(name) ?? new Map<string, Entry>();
            buckets.set(name, entries);
            return Promise.resolve({
                match: (key: string) => Promise.resolve(entries.get(key)),
                put: (key: string, value: Entry) => Promise.resolve(entries.set(key, value)),
            });
        },
    };
    const postMessage = vi.fn();
    const clients = {
        matchAll: () => Promise.resolve([]),
        openWindow: () => Promise.resolve({ postMessage }),
    };
    const registration = {
        scope,
        getNotifications: ({ tag }: { tag: string }) =>
            Promise.resolve([...cards.values()].filter((item) => item.tag === tag)),
        showNotification: (title: string, options: Omit<Card, "title" | "close">) => {
            operations.push("show " + options.tag);
            cards.set(options.tag, {
                ...options,
                title,
                close: () => {
                    operations.push("close " + options.tag);
                    cards.delete(options.tag);
                },
            });
            return Promise.resolve();
        },
    };

    function boot() {
        const listeners = new Map<string, (event: unknown) => void>();
        const self = {
            registration,
            caches,
            navigator: { userAgent: safari ? "iPhone AppleWebKit/605.1.15 Safari/605" : "Chrome/130" },
            addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
            importScripts: (path: string) => {
                expect(path).toBe("./job-notices.js");
                runInNewContext(jobs, { self, URL, Response: Entry, Date });
            },
        };
        runInNewContext(worker, { self, clients, URL });
        function dispatch(name: string, event: object) {
            let done: Promise<unknown> | undefined;
            listeners.get(name)?.({
                ...event,
                waitUntil: (promise: Promise<unknown>) => {
                    done = promise;
                },
            });
            if (!done) throw new Error("The worker did not keep the event alive");
            return done;
        }
        return {
            push: (data: unknown) => dispatch("push", { data: { json: () => data } }),
            tap: (tag: string) => dispatch("notificationclick", { notification: cards.get(tag) }),
            dismiss: (notification: Card) => {
                if (cards.get(notification.tag) === notification) cards.delete(notification.tag);
                return dispatch("notificationclose", { notification });
            },
        };
    }
    return { boot, cards, buckets, operations, postMessage, caches, registration };
}

describe("long job push", () => {
    afterEach(() => vi.useRealTimers());

    it("shows progress silently and rings only for help and completion", async () => {
        const { boot, cards } = device();
        const { push } = boot();
        await push(notice("working", 1));
        expect(cards.get("job:a")).toMatchObject({ body: "working", silent: true, renotify: false });
        await push(notice("needsYou", 2));
        expect(cards.get("job:a")).toMatchObject({ body: "needsYou", silent: false, renotify: true });
        await push(notice("done", 3));
        expect(cards.get("job:a")).toMatchObject({ body: "done", silent: false, renotify: true });
        expect(cards.size).toBe(1);
    });

    it("keeps two jobs distinct from one another and from an ordinary message in the same chat", async () => {
        const { boot, cards } = device();
        const { push } = boot();
        await Promise.all([push(notice("working", 1)), push(notice("done", 1, "job:b"))]);
        await push({ title: "Message", chatRoomId: "!test:example.test" });
        expect([...cards.keys()].sort()).toEqual(["chat:!test:example.test", "job:a", "job:b"]);
    });

    it("serializes overlapping pushes, rejects duplicates and never replaces help or done with progress", async () => {
        const { boot, cards, operations } = device();
        const { push } = boot();
        await Promise.all([push(notice("needsYou", 2)), push(notice("working", 1))]);
        await push(notice("working", 3));
        expect(cards.get("job:a")?.body).toBe("needsYou");
        await push(notice("needsYou", 2));
        await Promise.all([push(notice("done", 4)), push(notice("working", 3))]);
        await push(notice("working", 5));
        await push(notice("needsYou", 6));
        expect(cards.get("job:a")?.body).toBe("done");
        expect(operations).toEqual(["show job:a", "show job:a"]);
    });

    it("retries an interrupted display, then remembers the delivered notice across restarts", async () => {
        const { boot, cards, operations, registration } = device();
        const done = notice("done", 7);
        vi.spyOn(registration, "showNotification").mockRejectedValueOnce(new Error("worker stopped before display"));
        await expect(boot().push(done)).rejects.toThrow("worker stopped before display");
        expect(cards.size).toBe(0);
        await boot().push(done);
        expect(cards.get(done.tag)).toMatchObject({ body: "done", silent: false });
        cards.clear();
        await boot().push(done);
        expect(operations).toEqual(["show job:a"]);
        expect(cards.size).toBe(0);
    });

    it("recovers a visible delivery after a restart before the order was saved, even after later dismissal", async () => {
        const { boot, cards, operations, caches } = device();
        const done = notice("done", 7);
        const open = caches.open;
        vi.spyOn(caches, "open").mockImplementationOnce(async (name) => ({
            ...(await open(name)),
            put: () => Promise.reject(new Error("worker stopped after display")),
        }));
        await boot().push(done);
        expect(cards.get(done.tag)?.body).toBe("done");
        await boot().push(done);
        expect(operations).toEqual(["show job:a"]);
        cards.clear();
        await boot().push(done);
        await boot().push(notice("working", 6));
        expect(cards.size).toBe(0);
        expect(operations).toEqual(["show job:a"]);
    });

    it.each(["tap", "dismiss"])(
        "remembers a delivered notice on %s if the worker stopped after showing it",
        async (action) => {
            const { boot, cards, operations, buckets } = device();
            const done = notice("done", 3);
            await boot().push(done);
            // Restart with just the OS card: the order write did not survive.
            buckets.clear();
            const delivered = cards.get(done.tag);
            if (!delivered) throw new Error("Expected a visible notification");
            if (action === "tap") await boot().tap(done.tag);
            else await boot().dismiss(delivered);
            await boot().push(done);
            expect(cards.size).toBe(0);
            expect(operations.filter((op) => op.startsWith("show"))).toEqual(["show job:a"]);
        }
    );

    it("a late dismissal never rolls back a later delivery", async () => {
        const { boot, cards, operations } = device();
        const push = boot().push;
        await push(notice("working", 1));
        const progress = cards.get("job:a");
        if (!progress) throw new Error("Expected a visible notification");
        await push(notice("done", 2));
        await boot().dismiss(progress);
        cards.clear();
        await boot().push(notice("done", 2));
        expect(operations).toEqual(["show job:a", "show job:a"]);
    });

    it("remembers the latest shown order after dismissal, midnight and a worker restart", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-01T23:59:00Z"));
        const { boot, cards, buckets } = device();
        await boot().push(notice("working", 4));
        cards.clear();
        vi.setSystemTime(new Date("2026-12-02T00:01:00Z"));
        await boot().push(notice("needsYou", 3));
        expect(cards.size).toBe(0);
        await boot().push(notice("done", 5));
        cards.clear();
        await boot().push(notice("working", 4));
        expect(cards.size).toBe(0);
        expect(
            await Promise.all(
                [...buckets.values()].flatMap((bucket) => [...bucket.values()].map((item) => item.json()))
            )
        ).toEqual([
            { state: "working", sequence: 4 },
            { state: "done", sequence: 5 },
        ]);
        vi.setSystemTime(new Date("2026-12-04T00:01:00Z"));
        await boot().push(notice("done", 1, "job:b"));
        expect(buckets.size).toBe(1);
    });

    it("closes only the old iPhone card before replacement and silently repeats the current result on stale delivery", async () => {
        const { boot, cards, operations } = device(true);
        const { push } = boot();
        await push(notice("needsYou", 2));
        await push(notice("needsYou", 1, "job:b"));
        await push(notice("done", 3));
        expect(operations).toEqual(["show job:a", "show job:b", "close job:a", "show job:a"]);
        await boot().push(notice("done", 3));
        expect(cards.get("job:a")).toMatchObject({ body: "done", silent: true, renotify: false });
        expect(cards.size).toBe(2);
        await push(notice("working", 1));
        expect(cards.get("job:a")).toMatchObject({ body: "done", silent: true, renotify: false });
        expect(cards.get("job:b")?.body).toBe("needsYou");
    });

    it("opens the originating chat and falls back to the Brick for a goal without a room", async () => {
        const { boot, postMessage } = device();
        const { push, tap } = boot();
        await push(notice("done", 1));
        await tap("job:a");
        expect(postMessage).toHaveBeenCalledWith({ type: "openChat", data: { chatRoomId: "!test:example.test" } });
        const goal = notice("needsYou", 1, "job:b");
        await push({ ...goal, job: { ...goal.job, chatRoomId: undefined } });
        await tap("job:b");
        expect(postMessage).toHaveBeenCalledWith({
            type: "openChat",
            data: { chatRoomId: "#brick-chat=example-brick" },
        });
    });

    it("leaves a visible result alone when storage is temporarily unavailable", async () => {
        const { boot, cards, caches } = device();
        const { push } = boot();
        await push(notice("done", 3));
        vi.spyOn(caches, "keys").mockRejectedValue(new Error("storage unavailable"));
        await push(notice("working", 1));
        expect(cards.get("job:a")?.body).toBe("done");
    });
});
