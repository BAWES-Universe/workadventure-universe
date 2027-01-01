import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const worker = readFileSync(resolve(__dirname, "../../../../public/service-worker.js"), "utf8");
const notices = readFileSync(resolve(__dirname, "../../../../public/friend-notices.js"), "utf8");
const scope = "https://play.example.test/";
const tag = "friend-live:person";
const id = "00000000-0000-4000-8000-000000000001";
function notice(delivery = id, here = false) {
    return {
        title: "Sarah",
        body: here ? "is in your Studio" : "is live in Studio",
        tag: here ? "friend-here:person" : tag,
        url: "/@/example/world/room",
        friend: {
            id: delivery,
            expiresAt: Date.now() + (here ? 60 : 15) * 60 * 1000,
            kind: here ? "friendInRoom" : "friendLive",
            roomName: "Studio",
        },
    };
}

type Card = {
    title: string;
    body: string;
    data: { tabUrl: string; friend?: { id: string; expiresAt: number } };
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
function device(language = "en-US", safari = false, locks?: { request: (tag: string, run: () => Promise<void>) => Promise<void> }) {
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
            location: { origin: new URL(scope).origin },
            navigator: { language, locks, userAgent: safari ? "iPhone AppleWebKit/605.1.15 Safari/605" : "Chrome/130" },
            addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
            set onnotificationclose(listener: (event: unknown) => void) {
                listeners.set("notificationclose", listener);
            },
            importScripts: (path: string) => {
                expect(path).toBe("./friend-notices.js");
                runInNewContext(notices, { self, URL, Response: Entry, Date });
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

describe("friend notices", () => {
    afterEach(() => vi.useRealTimers());

    it("shows once on concurrent retries, reboots and dismissal, without caching a name or destination", async () => {
        const { boot, cards, operations, buckets } = device();
        const data = notice();
        const first = boot();
        await Promise.all([first.push(data), first.push(data)]);
        await boot().push(data);
        const card = cards.get(tag)!;
        expect(card).toMatchObject({ title: data.title, body: data.body, data: { tabUrl: data.url } });
        await boot().dismiss(card);
        await boot().push(data);
        expect(operations).toEqual(["show " + tag]);
        expect(cards.size).toBe(0);
        expect(buckets.size).toBeGreaterThan(0);
        const stored = JSON.stringify([...buckets.values()].flatMap((bucket) => [...bucket.entries()]));
        expect(stored).not.toMatch(/Sarah|Studio|person|example\/world/);
    });

    it("serializes two worker versions through display and the receipt write", async () => {
        let last = Promise.resolve();
        const request = vi.fn((_tag: string, run: () => Promise<void>) => (last = last.then(run)));
        const { boot, operations } = device("en-US", false, { request });
        const data = notice();
        await Promise.all([boot().push(data), boot().push(data)]);
        expect(request).toHaveBeenCalledTimes(2);
        expect(operations).toEqual(["show " + tag]);
    });

    it("only records a successful show, so a delivery interrupted before display can be retried", async () => {
        const { boot, registration, operations } = device();
        const data = notice();
        vi.spyOn(registration, "showNotification").mockRejectedValueOnce(new Error("interrupted"));
        await expect(boot().push(data)).rejects.toThrow("interrupted");
        await boot().push(data);
        await boot().push(data);
        expect(operations).toEqual(["show " + tag]);
    });

    it.each(["tap", "dismiss", "visible"] as const)("recovers proof from a %s after a missed cache write", async (how) => {
        const { boot, caches, cards, operations } = device();
        const data = notice();
        vi.spyOn(caches, "open").mockRejectedValueOnce(new Error("storage busy"));
        await boot().push(data);
        expect(await caches.keys()).toEqual([]);
        if (how === "tap") await boot().tap(tag);
        else if (how === "dismiss") await boot().dismiss(cards.get(tag)!);
        else await boot().push(data);
        cards.clear();
        await boot().push(data);
        expect(operations.filter((action) => action.startsWith("show "))).toHaveLength(1);
    });

    it("skips expired pushes and removes old buckets on the next delivery", async () => {
        vi.useFakeTimers();
        const { boot, operations, buckets } = device();
        const old = notice();
        await boot().push(old);
        const [bucket] = buckets.keys();
        vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000);
        await boot().push(old);
        await boot().push(notice(id + "a"));
        expect(operations).toHaveLength(2);
        expect(buckets.has(bucket)).toBe(false);
    });

    it("replaces by tag on WebKit, with only one audible delivery for each new event", async () => {
        const { boot, cards, operations } = device("en-US", true);
        const first = notice();
        await boot().push(first);
        const next = notice(id + "b");
        await boot().push(next);
        await boot().push(first);
        expect(cards.get(tag)?.data.friend?.id).toBe(next.friend.id);
        expect(cards.size).toBe(1);
        expect(operations).toEqual(["show " + tag, "close " + tag, "show " + tag]);
    });

    it("uses the Arabic device language for both kinds, including an unnamed friend", async () => {
        const { boot, cards } = device("ar-KW");
        const here = notice(id + "c", true);
        await boot().push({ ...here, title: "Someone", friend: { ...here.friend, unnamed: true } });
        await boot().push(notice());
        expect(cards.get(here.tag)).toMatchObject({ title: "شخص ما", body: "في غرفتك Studio" });
        expect(cards.get(tag)).toMatchObject({ title: "Sarah", body: "بث مباشر في Studio" });
    });
});
