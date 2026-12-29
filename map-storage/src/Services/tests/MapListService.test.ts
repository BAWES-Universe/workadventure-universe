import { setImmediate } from "node:timers/promises";
import type { MapsCacheFileFormat } from "@workadventure/map-editor";
import { WAMVersionHash } from "@workadventure/map-editor/src/WAMVersionHash";
import axios, { type AxiosResponse } from "axios";
import { describe, it, vi, expect } from "vitest";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
    process.env.ENABLE_WEB_HOOK = "true";
});

vi.mock("@sentry/node", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    captureException: vi.fn(),
}));

import * as Sentry from "@sentry/node";
import { MapListService } from "../MapListService";
import { FileNotFoundError } from "../../Upload/FileNotFoundError";
import type { FileSystemInterface, FileVersion } from "../../Upload/FileSystemInterface";
import { WebHookService } from "../WebHookService";

type ReadWamFile = (wamFilePath: string, domain: string) => Promise<unknown>;

function createReadWamFile(readError: unknown): ReadWamFile {
    const fileSystem = {
        readFileAsString: vi.fn().mockRejectedValue(readError),
    } as unknown as FileSystemInterface;
    const service = new MapListService(fileSystem, new WebHookService(undefined));
    const { readWamFile } = service as unknown as { readWamFile: ReadWamFile };
    return readWamFile.bind(service);
}

describe("MapListService.readWamFile", () => {
    it("wraps an Error using its message and keeps it as the cause", async () => {
        const original = new Error("connection refused");
        const readWamFile = createReadWamFile(original);

        const thrown = await readWamFile("test.wam", "example.com").catch((e: unknown) => e);

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toContain('Error while trying to read WAM file "test.wam"');
        expect((thrown as Error).message).toContain("connection refused");
        expect((thrown as Error).cause).toBe(original);
    });

    it("keeps the fields of a caught object that is not an Error, such as a file system code and path", async () => {
        const readWamFile = createReadWamFile({ code: "ENOENT", path: "/map.wam" });

        const thrown = await readWamFile("missing.wam", "example.com").catch((e: unknown) => e);

        expect((thrown as Error).message).toContain('{"code":"ENOENT","path":"/map.wam"}');
    });

    it("writes out an object that appears twice in different places, as it is not a cycle", async () => {
        const shared = { code: "EACCES" };
        const readWamFile = createReadWamFile({ first: shared, second: shared, nested: { again: shared } });

        const thrown = await readWamFile("shared.wam", "example.com").catch((e: unknown) => e);

        expect((thrown as Error).message).toContain(
            '{"first":{"code":"EACCES"},"second":{"code":"EACCES"},"nested":{"again":{"code":"EACCES"}}}'
        );
        expect((thrown as Error).message).not.toContain("[Circular]");
    });

    it("shows a reference to a parent that is two levels up as circular", async () => {
        const root: Record<string, unknown> = { child: { name: "inner" } };
        (root.child as Record<string, unknown>).back = root;
        const readWamFile = createReadWamFile(root);

        const thrown = await readWamFile("deep.wam", "example.com").catch((e: unknown) => e);

        expect((thrown as Error).message).toContain('{"child":{"name":"inner","back":"[Circular]"}}');
    });

    it("does not fail with a circular JSON error when the caught value is a circular object", async () => {
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        const readWamFile = createReadWamFile(circular);

        const thrown = await readWamFile("broken.wam", "example.com").catch((e: unknown) => e);

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toContain('Error while trying to read WAM file "broken.wam"');
        expect((thrown as Error).message).toContain('{"self":"[Circular]"}');
        expect((thrown as Error).message).not.toMatch(/circular structure/i);
        expect((thrown as Error).cause).toBe(circular);
    });
});

describe("repairing a failed map list refresh", () => {
    it("preserves a peer's cache update and retries the repair with its new ETag", async () => {
        const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };
        let cache = JSON.stringify({ version: WAMVersionHash, maps: {} });
        let etag = "first";
        const storage = {
            readFileAsString: (path: string, version?: FileVersion) => {
                if (path === "room.wam") {
                    if (etag === "first") {
                        etag = "second";
                        cache = JSON.stringify({
                            version: WAMVersionHash,
                            maps: { "peer.wam": { mapUrl: "peer.tmj" } },
                        });
                    }
                    return Promise.resolve(JSON.stringify(wam));
                }
                if (version) version.etag = etag;
                return Promise.resolve(cache);
            },
            writeStringAsFile: vi
                .fn((_path: string, content: string, version?: FileVersion) => {
                    if (version && version.etag !== etag) return Promise.reject(new Error("412"));
                    cache = content;
                    return Promise.resolve();
                })
                .mockRejectedValueOnce(new Error("cache unavailable")),
        };
        const hooks = new WebHookService(undefined);
        const notify = vi.spyOn(hooks, "callWebHook");
        const service = new MapListService(storage as unknown as FileSystemInterface, hooks);
        await expect(service.updateWAMFileInCache("host", "room.wam", wam)).rejects.toThrow("cache unavailable");
        await service.readCacheFile("host");
        expect(JSON.parse(cache)).toMatchObject({ maps: { "peer.wam": { mapUrl: "peer.tmj" } } });
        expect(notify).not.toHaveBeenCalled();
        await service.readCacheFile("host");
        expect(JSON.parse(cache)).toMatchObject({
            maps: { "peer.wam": { mapUrl: "peer.tmj" }, "room.wam": { mapUrl: "new.tmj" } },
        });
        expect(notify).toHaveBeenCalledOnce();
    });

    it.each(["save", "repair"])("waits at shutdown for a pending %s webhook", async (when) => {
        const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };
        const cache = JSON.stringify({ version: WAMVersionHash, maps: {} });
        const storage = {
            readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? JSON.stringify(wam) : cache),
            writeStringAsFile: vi.fn().mockResolvedValue(undefined),
        };
        const service = new MapListService(
            storage as unknown as FileSystemInterface,
            new WebHookService("https://hooks.invalid/maps")
        );
        let finish!: () => void;
        const response = new Promise<AxiosResponse>((resolve) => {
            finish = () => resolve({ status: 200, statusText: "OK" } as AxiosResponse);
        });
        const post = vi.spyOn(axios, "post").mockReturnValue(response);
        try {
            if (when === "repair") storage.writeStringAsFile.mockRejectedValueOnce(new Error("offline"));
            const update = service.updateWAMFileInCache("host", "room.wam", wam);
            if (when === "repair") await expect(update).rejects.toThrow("offline");
            else await update;
            const exited = vi.fn();
            const stopping = service.drain().then(exited);
            await setImmediate();
            expect(post).toHaveBeenCalledOnce();
            expect(exited).not.toHaveBeenCalled();
            finish();
            await stopping;
            expect(exited).toHaveBeenCalledOnce();
        } finally {
            finish();
            post.mockRestore();
        }
    });

    it.each(["next read", "shutdown"])("uses the latest WAM on %s even with a valid old cache", async (when) => {
        const wam = { version: "2.0.0", mapUrl: "old.tmj", areas: [], entities: {}, entityCollections: [] };
        let cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: wam.mapUrl } } });
        const hooks = new WebHookService(undefined);
        const callWebHook = vi.spyOn(hooks, "callWebHook");
        const source = vi.fn(() =>
            JSON.stringify({
                ...wam,
                mapUrl: "latest.tmj",
                areas: [
                    {
                        id: "desk",
                        name: "Desk",
                        x: 0,
                        y: 0,
                        width: 5,
                        height: 5,
                        visible: true,
                        properties: [{ id: "a", type: "areaDescriptionProperties", searchable: true }],
                    },
                ],
                entities: {
                    chair: {
                        x: 2,
                        y: 2,
                        prefabRef: { id: "chair", collectionName: "Furniture" },
                        properties: [{ id: "e", type: "entityDescriptionProperties", searchable: true }],
                    },
                },
            })
        );
        const storage = {
            readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? source() : cache),
            writeStringAsFile: vi
                .fn((_path: string, content: string) => {
                    cache = content;
                    return Promise.resolve();
                })
                .mockRejectedValueOnce(new Error("cache unavailable")),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, hooks);
        await expect(
            service.updateWAMFileInCache("host", "/room.wam", { ...wam, mapUrl: "intermediate.tmj" })
        ).rejects.toThrow("cache unavailable");
        // Another change landed during the outage. Retrying the original payload would lose that update.
        if (when === "shutdown") await service.drain();
        else await service.readCacheFile("reader");
        expect(JSON.parse(cache)).toMatchObject({
            maps: {
                "room.wam": {
                    mapUrl: "latest.tmj",
                    metadata: { areasSearchable: 1, entitiesSearchable: 1 },
                },
            },
        });
        await service.readCacheFile("host");
        expect(source).toHaveBeenCalledTimes(1);
        expect(callWebHook).toHaveBeenCalledOnce();
        expect(callWebHook).toHaveBeenCalledWith("host", "room.wam", "update");
    });

    it("keeps the list readable and retries only the failed entry", async () => {
        const hooks = new WebHookService(undefined);
        const callWebHook = vi.spyOn(hooks, "callWebHook");
        const wam = { version: "2.0.0", mapUrl: "latest.tmj", areas: [], entities: {}, entityCollections: [] };
        let cache = JSON.stringify({ version: WAMVersionHash, maps: { "broken.wam": { mapUrl: "old.tmj" } } });
        let broken = true;
        const storage = {
            readFileAsString: (path: string) => {
                if (path === "broken.wam" && broken) return Promise.reject(new Error("read failed"));
                return Promise.resolve(path === MapListService.CACHE_NAME ? cache : JSON.stringify(wam));
            },
            writeStringAsFile: vi
                .fn((_path: string, content: string) => {
                    cache = content;
                    return Promise.resolve();
                })
                .mockRejectedValueOnce(new Error("offline"))
                .mockRejectedValueOnce(new Error("offline")),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, hooks);
        await expect(service.updateWAMFileInCache("host", "broken.wam", wam)).rejects.toThrow("offline");
        await expect(service.updateWAMFileInCache("host", "healthy.wam", wam)).rejects.toThrow("offline");
        expect((await service.readCacheFile("reader")).maps).toMatchObject({
            "broken.wam": { mapUrl: "old.tmj" },
            "healthy.wam": { mapUrl: "latest.tmj" },
        });
        await expect(service.drain()).rejects.toThrow();
        expect(callWebHook).toHaveBeenCalledOnce();
        expect(callWebHook).toHaveBeenCalledWith("host", "healthy.wam", "update");
        broken = false;
        expect((await service.readCacheFile("reader")).maps["broken.wam"].mapUrl).toBe("latest.tmj");
        await service.drain();
        expect(callWebHook).toHaveBeenCalledTimes(2);
        expect(callWebHook).toHaveBeenCalledWith("host", "broken.wam", "update");
    });

    it("notifies deletion once, only after the repaired list is durable", async () => {
        const hooks = new WebHookService(undefined);
        const callWebHook = vi.spyOn(hooks, "callWebHook");
        const cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: "old.tmj" } } });
        const storage = {
            readFileAsString: (path: string) =>
                path === "room.wam" ? Promise.reject(new FileNotFoundError("gone")) : Promise.resolve(cache),
            writeStringAsFile: vi
                .fn()
                .mockRejectedValueOnce(new Error("unavailable"))
                .mockRejectedValueOnce(new Error("still unavailable"))
                .mockResolvedValue(undefined),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, hooks);
        await expect(
            service.updateWAMFileInCache("host", "/room.wam", {
                version: "2.0.0",
                mapUrl: "new.tmj",
                areas: [],
                entities: {},
                entityCollections: [],
            })
        ).rejects.toThrow("unavailable");
        expect((await service.readCacheFile("reader")).maps["room.wam"].mapUrl).toBe("old.tmj");
        expect(callWebHook).not.toHaveBeenCalled();
        expect((await service.readCacheFile("reader")).maps).toEqual({});
        expect(callWebHook).toHaveBeenCalledOnce();
        expect(callWebHook).toHaveBeenCalledWith("host", "room.wam", "delete");
    });
});

describe("a map list that could not be updated", () => {
    const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };
    const storage = () => {
        const cache = JSON.stringify({ version: WAMVersionHash, maps: {} });
        return {
            readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? JSON.stringify(wam) : cache),
            writeStringAsFile: vi.fn().mockRejectedValue(new Error("offline")),
            deleteFiles: vi.fn().mockResolvedValue(undefined),
        };
    };

    it("is discarded at shutdown, so the next process rebuilds it from the files", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const store = storage();
        const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));
        await expect(service.updateWAMFileInCache("host", "room.wam", wam)).rejects.toThrow("offline");
        await expect(service.drain()).rejects.toThrow("Could not repair");
        expect(store.deleteFiles).toHaveBeenCalledWith(MapListService.CACHE_NAME);
    });

    it("is repaired later without waiting for anyone to read it", async () => {
        vi.useFakeTimers();
        try {
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            const store = storage();
            const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));
            await expect(service.updateWAMFileInCache("host", "room.wam", wam)).rejects.toThrow("offline");
            store.writeStringAsFile.mockResolvedValue(undefined);
            await vi.advanceTimersByTimeAsync(30_000);
            expect(store.writeStringAsFile).toHaveBeenCalledTimes(2);
            expect(store.writeStringAsFile.mock.calls[1][1]).toContain("new.tmj");
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("MapListService.readCacheFile", () => {
    it("reports and rethrows an S3 error whose response is circular instead of failing to stringify it", async () => {
        const response: Record<string, unknown> = {};
        const request: Record<string, unknown> = { res: response };
        response.req = request;
        const slowDown = Object.assign(new Error("UnknownError"), {
            name: "SlowDown",
            $response: { body: response },
        });
        const fileSystem = {
            listFiles: vi.fn().mockResolvedValue([]),
            readFileAsString: vi.fn().mockRejectedValue(slowDown),
            writeStringAsFile: vi.fn().mockResolvedValue(undefined),
        } as unknown as FileSystemInterface;
        const webHookService = { callWebHook: vi.fn() } as unknown as WebHookService;
        const service = new MapListService(fileSystem, webHookService);
        const captureException = vi.mocked(Sentry.captureException);
        captureException.mockClear();

        const thrown = await service.readCacheFile("example.com").catch((e: unknown) => e);

        expect(thrown).toBe(slowDown);
        expect(captureException).toHaveBeenCalledTimes(1);
        const [reported, hint] = captureException.mock.calls[0];
        expect(reported).toBeInstanceOf(Error);
        expect((reported as Error).message).toContain("Error while trying to read a cache file for domain example.com");
        expect((reported as Error).message).toContain("UnknownError");
        expect((reported as Error).cause).toBe(slowDown);
        expect(hint).toEqual({ extra: { domain: "example.com" } });
    });
});

describe("a map list left out of date by a shutdown", () => {
    const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };

    it("is marked rather than discarded, and repaired by the next process", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        let cache = JSON.stringify({ version: WAMVersionHash, maps: { "peer.wam": { mapUrl: "peer.tmj" } } });
        const storage = {
            readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? JSON.stringify(wam) : cache),
            // The list cannot take the room's entry while the first process runs, only the short note.
            writeStringAsFile: vi.fn((_path: string, content: string) => {
                if (!content.includes("unrepaired")) return Promise.reject(new Error("offline"));
                cache = content;
                return Promise.resolve();
            }),
            deleteFiles: vi.fn(),
        };
        const first = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        await expect(first.updateWAMFileInCache("host", "room.wam", wam)).rejects.toThrow("offline");
        await expect(first.drain()).rejects.toThrow("Could not repair");
        expect(storage.deleteFiles).not.toHaveBeenCalled();
        expect(JSON.parse(cache)).toMatchObject({
            maps: { "peer.wam": { mapUrl: "peer.tmj" } },
            unrepaired: ["room.wam"],
        });
        // An older map-storage rebuilds a list of a version it does not expect.
        expect((JSON.parse(cache) as { version: string }).version).not.toBe(WAMVersionHash);

        storage.writeStringAsFile.mockImplementation((_path: string, content: string) => {
            cache = content;
            return Promise.resolve();
        });
        const next = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        await next.readCacheFile("host");
        expect(JSON.parse(cache)).toMatchObject({
            maps: { "peer.wam": { mapUrl: "peer.tmj" }, "room.wam": { mapUrl: "new.tmj" } },
        });
        expect(JSON.parse(cache)).not.toHaveProperty("unrepaired");
        expect(JSON.parse(cache)).toMatchObject({ version: WAMVersionHash });
    });

    it("reads a room that another writer marked again, in case its write lands after", async () => {
        vi.useFakeTimers();
        let room = { ...wam, mapUrl: "old.tmj" };
        let cache = JSON.stringify({ version: `${WAMVersionHash}-unrepaired`, maps: {}, unrepaired: ["room.wam"] });
        const storage = {
            readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? JSON.stringify(room) : cache),
            writeStringAsFile: (_path: string, content: string) => {
                cache = content;
                return Promise.resolve();
            },
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        // Read before the write of the process that marked it got there.
        await service.readCacheFile("host");
        expect(JSON.parse(cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "old.tmj" } } });
        room = { ...wam, mapUrl: "new.tmj" };

        await vi.advanceTimersByTimeAsync(MapListService.lateWriteChecksMs[0]);

        expect(JSON.parse(cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "new.tmj" } } });
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("answers with the list when many rooms to repair are slow, and keeps them queued", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const readMs = MapListService.repairReadMs;
        // Longer than the whole answer may take, and over before anything is tried again.
        MapListService.repairReadMs = MapListService.repairBudgetMs * 1.5;
        const unrepaired = Array.from({ length: 250 }, (_, i) => `room${i}.wam`);
        const cache = JSON.stringify({ version: `${WAMVersionHash}-unrepaired`, maps: {}, unrepaired });
        const storage = {
            readFileAsString: (path: string) =>
                path.endsWith(".wam")
                    ? new Promise<string>(() => {
                          // A store that never answers for these rooms.
                      })
                    : Promise.resolve(cache),
            writeStringAsFile: vi.fn(),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        let answered: MapsCacheFileFormat | undefined;
        const reading = service.readCacheFile("host").then((list) => {
            answered = list;
        });

        await vi.advanceTimersByTimeAsync(MapListService.repairBudgetMs);
        await reading;

        expect(answered?.unrepaired).toHaveLength(250);
        expect(storage.writeStringAsFile).not.toHaveBeenCalled();
        // The waits still running end.
        await vi.advanceTimersByTimeAsync(MapListService.repairReadMs);
        vi.clearAllTimers();
        vi.useRealTimers();
        // eslint-disable-next-line require-atomic-updates
        MapListService.repairReadMs = readMs;
    });

    it("starts no more reads while those it gave up waiting for are unanswered", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const unrepaired = Array.from({ length: 250 }, (_, i) => `room${i}.wam`);
        const cache = JSON.stringify({ version: `${WAMVersionHash}-unrepaired`, maps: {}, unrepaired });
        let reading = 0;
        const storage = {
            readFileAsString: (path: string) => {
                if (!path.endsWith(".wam")) return Promise.resolve(cache);
                reading++;
                return new Promise<string>(() => {
                    // A store that never answers for these rooms.
                });
            },
            writeStringAsFile: vi.fn(),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));

        const { repairReadLimit } = service as unknown as { repairReadLimit: { pendingCount: number } };

        const first = service.readCacheFile("host");
        await vi.advanceTimersByTimeAsync(MapListService.repairBudgetMs);
        await first;
        const atOnce = reading;
        const queued = repairReadLimit.pendingCount;
        const second = service.readCacheFile("host");
        await vi.advanceTimersByTimeAsync(MapListService.repairBudgetMs);
        await second;

        expect(atOnce).toBeLessThan(250);
        expect(reading).toBe(atOnce);
        // Nor is a room that still waits its turn asked for again.
        expect(repairReadLimit.pendingCount).toBe(queued);
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("notes a queued repair before it reads the room, and gives up on a read that never ends", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        let cache = JSON.stringify({ version: WAMVersionHash, maps: {} });
        const storage = {
            readFileAsString: (path: string) =>
                path === "room.wam"
                    ? new Promise<string>(() => {
                          // A store that never answers for this room.
                      })
                    : Promise.resolve(cache),
            writeStringAsFile: vi.fn((_path: string, content: string) => {
                cache = content;
                return Promise.resolve();
            }),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        await service.queueRemovalRepairs("host", ["room.wam"]);

        const draining = expect(service.drain()).rejects.toThrow("Could not repair");
        await vi.advanceTimersByTimeAsync(0);
        expect(JSON.parse(cache)).toMatchObject({ unrepaired: ["room.wam"] });
        await vi.advanceTimersByTimeAsync(MapListService.repairReadMs);
        await draining;
        vi.useRealTimers();
    });

    it("notes every room still being written with one update of the list", async () => {
        vi.useFakeTimers();
        let cache = JSON.stringify({ version: WAMVersionHash, maps: {} });
        const storage = {
            readFileAsString: () => Promise.resolve(cache),
            writeStringAsFile: vi.fn((_path: string, content: string) => {
                cache = content;
                return Promise.resolve();
            }),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        const never = new Promise<void>(() => {
            // A ZIP whose rooms are not listed yet.
        });
        for (const room of ["one.wam", "two.wam", "three.wam"]) {
            void service.whileWriting("host", room, () => never);
        }

        const draining = service.drain();
        await vi.advanceTimersByTimeAsync(0);

        expect(storage.writeStringAsFile).toHaveBeenCalledOnce();
        expect(JSON.parse(cache)).toMatchObject({ unrepaired: ["one.wam", "two.wam", "three.wam"] });
        await vi.advanceTimersByTimeAsync(2_000);
        await draining;
        vi.useRealTimers();
    });

    it("keeps retrying the entries it was left, without waiting for a reader", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        let cache = JSON.stringify({ version: WAMVersionHash, maps: {}, unrepaired: ["room.wam"] });
        let down = true;
        const storage = {
            readFileAsString: (path: string) => {
                if (path !== "room.wam") return Promise.resolve(cache);
                return down ? Promise.reject(new Error("offline")) : Promise.resolve(JSON.stringify(wam));
            },
            writeStringAsFile: (_path: string, content: string) => {
                cache = content;
                return Promise.resolve();
            },
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        await service.readCacheFile("host");
        down = false;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(JSON.parse(cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "new.tmj" } } });
        vi.useRealTimers();
    });
});

describe("a map list that two processes write", () => {
    const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };
    const conflict = () => Object.assign(new Error("changed"), { $metadata: { httpStatusCode: 412 } });
    const shared = () => {
        const store = {
            cache: JSON.stringify({ version: WAMVersionHash, maps: {} }),
            readFileAsString: (path: string, version?: FileVersion) => {
                if (path === "room.wam") return Promise.resolve(JSON.stringify(wam));
                if (version) version.etag = store.cache;
                return Promise.resolve(store.cache);
            },
            writeStringAsFile: vi.fn((_path: string, content: string, version?: FileVersion) => {
                if (version && version.etag !== store.cache) return Promise.reject(conflict());
                store.cache = content;
                return Promise.resolve();
            }),
        };
        return store;
    };

    it("does not hold up the list on a room too slow to read again before listing it", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const store = shared();
        store.cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: "old.tmj" } } });
        const read = store.readFileAsString;
        store.readFileAsString = (path, version) =>
            path === "room.wam"
                ? new Promise<string>(() => {
                      // A store that never answers for this room.
                  })
                : read(path, version);
        const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));
        const listing = expect(
            service.updateWAMFileInCache("host", "room.wam", { ...wam, mapUrl: "new.tmj" })
        ).rejects.toThrow("too long");
        const reading = service.readCacheFile("host");

        await vi.advanceTimersByTimeAsync(MapListService.repairReadMs + MapListService.repairBudgetMs);

        await listing;
        await expect(reading).resolves.toMatchObject({ maps: { "room.wam": { mapUrl: "old.tmj" } } });
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("keeps the repair the other noted while this one was writing", async () => {
        const store = shared();
        store.writeStringAsFile.mockImplementationOnce(() => {
            store.cache = JSON.stringify({
                version: `${WAMVersionHash}-unrepaired`,
                maps: {},
                unrepaired: ["other.wam"],
            });
            return Promise.reject(conflict());
        });
        const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));

        await service.updateWAMFileInCache("host", "room.wam", wam);

        expect(JSON.parse(store.cache)).toMatchObject({
            version: `${WAMVersionHash}-unrepaired`,
            unrepaired: ["other.wam"],
            maps: { "room.wam": { mapUrl: "new.tmj" } },
        });
    });

    it("notes an entry to repair in the list itself", async () => {
        const store = shared();
        const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));

        await service.noteUnrepaired("host", "/room.wam");

        expect(JSON.parse(store.cache)).toMatchObject({
            version: `${WAMVersionHash}-unrepaired`,
            unrepaired: ["room.wam"],
        });
    });

    it("saves a repair where the store names no version of what it returned", async () => {
        const store = shared();
        store.cache = JSON.stringify({ version: `${WAMVersionHash}-unrepaired`, maps: {}, unrepaired: ["room.wam"] });
        const service = new MapListService(
            {
                readFileAsString: (path: string, version?: FileVersion) => {
                    if (path === "room.wam") return Promise.resolve(JSON.stringify(wam));
                    if (version) version.etag = undefined;
                    return Promise.resolve(store.cache);
                },
                // As the S3 store does: a write asked to be conditional needs a version to compare with.
                writeStringAsFile: (_path: string, content: string, version?: FileVersion) => {
                    if (version && !version.etag) return Promise.reject(new Error("no ETag"));
                    store.cache = content;
                    return Promise.resolve();
                },
            } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );

        await service.readCacheFile("host");

        expect(JSON.parse(store.cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "new.tmj" } } });
        expect(JSON.parse(store.cache)).not.toHaveProperty("unrepaired");
    });

    it("does not put an older entry back over the one another writer listed", async () => {
        const store = shared();
        store.writeStringAsFile.mockImplementationOnce(() => {
            store.cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: "new.tmj" } } });
            return Promise.reject(conflict());
        });
        const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));

        await service.updateWAMFileInCache("host", "room.wam", { ...wam, mapUrl: "older.tmj" });

        expect(JSON.parse(store.cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "new.tmj" } } });
    });

    it("keeps a noted repair when it rebuilds the list from the files", async () => {
        const store = shared();
        store.cache = JSON.stringify({ version: `${WAMVersionHash}-unrepaired`, maps: {}, unrepaired: ["room.wam"] });
        const service = new MapListService(
            { ...store, listFiles: () => Promise.resolve([]) } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );

        await service.generateCacheFile("host");

        expect(store.writeStringAsFile.mock.calls[0][2]).toBeDefined();
        expect(JSON.parse(store.writeStringAsFile.mock.calls[0][1])).toMatchObject({
            version: `${WAMVersionHash}-unrepaired`,
            unrepaired: ["room.wam"],
        });
    });

    it("builds the list from the rooms again when it changed while they were read", async () => {
        const store = shared();
        let room = "old.tmj";
        let raced = false;
        const service = new MapListService(
            {
                ...store,
                listFiles: () => Promise.resolve(["room.wam"]),
                readFileAsString: (path: string, version?: FileVersion) => {
                    if (!path.endsWith("room.wam")) return store.readFileAsString(path, version);
                    const read = JSON.stringify({ ...wam, mapUrl: room });
                    if (!raced) {
                        raced = true;
                        room = "newer.tmj";
                        store.cache = JSON.stringify({
                            version: WAMVersionHash,
                            maps: { "room.wam": { mapUrl: room } },
                        });
                    }
                    return Promise.resolve(read);
                },
            } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );

        await service.generateCacheFile("host");

        expect(JSON.parse(store.cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "newer.tmj" } } });
    });

    it.each([
        ["there is no list", new FileNotFoundError("none")],
        ["the store fails to answer", new Error("503")],
    ])("when %s, never writes over one another writer made", async (_case, failure) => {
        const writeStringAsFile = vi.fn().mockResolvedValue(undefined);
        const service = new MapListService(
            {
                listFiles: () => Promise.resolve([]),
                readFileAsString: () => Promise.reject(failure),
                writeStringAsFile,
            } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );
        const built = service.generateCacheFile("host");

        if (failure instanceof FileNotFoundError) {
            await built;
            expect(writeStringAsFile.mock.calls[0][2]).toEqual({ absent: true });
        } else {
            await expect(built).rejects.toThrow("503");
            expect(writeStringAsFile).not.toHaveBeenCalled();
        }
    });

    it("does not let a delayed update put an older entry over a newer one", async () => {
        const store = shared();
        store.cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: "new.tmj" } } });
        const service = new MapListService(store as unknown as FileSystemInterface, new WebHookService(undefined));

        await service.updateWAMFileInCache("host", "room.wam", { ...wam, mapUrl: "older.tmj" });

        expect(JSON.parse(store.cache)).toMatchObject({ maps: { "room.wam": { mapUrl: "new.tmj" } } });
    });

    it("keeps a repair noted during the room scan where the store cannot refuse the write", async () => {
        const store = shared();
        const service = new MapListService(
            {
                listFiles: () => Promise.resolve(["room.wam"]),
                readFileAsString: (path: string) => {
                    if (path !== "room.wam") return Promise.resolve(store.cache);
                    store.cache = JSON.stringify({
                        version: `${WAMVersionHash}-unrepaired`,
                        maps: {},
                        unrepaired: ["other.wam"],
                    });
                    return Promise.resolve(JSON.stringify(wam));
                },
                writeStringAsFile: (_path: string, content: string) => {
                    store.cache = content;
                    return Promise.resolve();
                },
            } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );

        await service.generateCacheFile("host");

        expect(JSON.parse(store.cache)).toMatchObject({ unrepaired: ["other.wam"] });
    });

    it("answers from the rooms when another writer keeps the list from being stored", async () => {
        const deleteFiles = vi.fn().mockResolvedValue(undefined);
        const readFileAsString = (path: string) =>
            path.endsWith("room.wam")
                ? Promise.resolve(JSON.stringify(wam))
                : Promise.reject(new FileNotFoundError("none"));
        const service = new MapListService(
            {
                listFiles: () => Promise.resolve(["room.wam"]),
                readFileAsString,
                writeStringAsFile: () => Promise.reject(conflict()),
                deleteFiles,
            } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );

        await expect(service.readCacheFile("host")).resolves.toMatchObject({
            maps: { "room.wam": { mapUrl: "new.tmj" } },
        });
        expect(deleteFiles).not.toHaveBeenCalled();
    });

    it("leaves a list another writer keeps changing, with its noted repairs, and repairs it later", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const store = shared();
        const winner = JSON.stringify({
            version: `${WAMVersionHash}-unrepaired`,
            maps: {},
            unrepaired: ["other.wam"],
        });
        for (let write = 1; write <= 5; write++) {
            store.writeStringAsFile.mockImplementationOnce(() => {
                store.cache = winner;
                return Promise.reject(conflict());
            });
        }
        const deleteFiles = vi.fn().mockResolvedValue(undefined);
        const service = new MapListService(
            {
                ...store,
                readFileAsString: (path: string, version?: FileVersion) => store.readFileAsString(path, version),
                listFiles: () => Promise.resolve(["room.wam"]),
                deleteFiles,
            } as unknown as FileSystemInterface,
            new WebHookService(undefined)
        );

        await service.generateCacheFile("host");
        expect(deleteFiles).not.toHaveBeenCalled();
        expect(store.cache).toBe(winner);

        await service.readCacheFile("host");
        expect(JSON.parse(store.cache)).toMatchObject({
            maps: { "room.wam": { mapUrl: "new.tmj" } },
            unrepaired: ["other.wam"],
        });
    });
});

describe("a room being written while map-storage stops", () => {
    const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };
    function setUp() {
        let cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: "old.tmj" } } });
        let file = JSON.stringify({ ...wam, mapUrl: "old.tmj" });
        const storage = {
            readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? file : cache),
            writeStringAsFile: vi.fn((_path: string, content: string) => {
                cache = content;
                return Promise.resolve();
            }),
        };
        const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
        return {
            service,
            list: () => JSON.parse(cache) as MapsCacheFileFormat,
            commit: () => (file = JSON.stringify(wam)),
        };
    }

    it("is noted in the list when its write does not finish in time, so the next process reads it again", async () => {
        vi.useFakeTimers();
        try {
            const { service, list, commit } = setUp();
            // The store's reply never comes: the request is cut off and its handler still waits.
            void service.whileWriting("host", "/room.wam", () => new Promise<void>(() => {}));
            const stopping = service.drain();
            await vi.advanceTimersByTimeAsync(0);
            // Noted before the wait, in case the process is stopped during it.
            expect(list().unrepaired).toEqual(["room.wam"]);
            await vi.advanceTimersByTimeAsync(2_000);
            await stopping;
            expect(list().unrepaired).toEqual(["room.wam"]);
            commit();
            expect((await service.readCacheFile("host")).maps["room.wam"].mapUrl).toBe("new.tmj");
        } finally {
            vi.useRealTimers();
        }
    });

    it("is listed before the process exits when its write finishes in time", async () => {
        const { service, list, commit } = setUp();
        let reply!: () => void;
        const written = new Promise<void>((resolve) => {
            reply = resolve;
        });
        const request = service.whileWriting("host", "room.wam", async () => {
            await written;
            commit();
            await service.updateWAMFileInCache("host", "room.wam", wam);
        });
        const stopping = service.drain();
        await setImmediate();
        reply();
        await Promise.all([request, stopping]);
        expect(list().maps["room.wam"].mapUrl).toBe("new.tmj");
        expect(list().unrepaired).toBeUndefined();
    });
});

it("keeps the repairs a rebuild queued while an entry was being updated", async () => {
    const wam = { version: "2.0.0", mapUrl: "new.tmj", areas: [], entities: {}, entityCollections: [] };
    const cache = JSON.stringify({ version: WAMVersionHash, maps: {} });
    const storage = {
        readFileAsString: (path: string) => Promise.resolve(path === "room.wam" ? JSON.stringify(wam) : cache),
        writeStringAsFile: vi.fn().mockResolvedValue(undefined),
    };
    const service = new MapListService(storage as unknown as FileSystemInterface, new WebHookService(undefined));
    const internal = service as unknown as {
        repairs: Map<string, { domain: string; domainsByPath: Map<string, string> }>;
        changeEntryNoLimit: () => Promise<boolean>;
    };
    // What a rebuild of a missing list does when another writer's list stays.
    vi.spyOn(internal, "changeEntryNoLimit").mockImplementation(() => {
        internal.repairs.set(MapListService.CACHE_NAME, {
            domain: "host",
            domainsByPath: new Map([["other.wam", "host"]]),
        });
        return Promise.resolve(true);
    });
    await service.updateWAMFileInCache("host", "room.wam", wam);
    expect([...(internal.repairs.get(MapListService.CACHE_NAME)?.domainsByPath.keys() ?? [])]).toEqual(["other.wam"]);
});
