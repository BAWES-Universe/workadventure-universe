import { WAMVersionHash } from "@workadventure/map-editor/src/WAMVersionHash";
import { describe, it, vi, expect } from "vitest";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
    process.env.ENABLE_WEB_HOOK = "true";
});

// Mock WebHookService
vi.mock("../WebHookService");

import { MapListService } from "../MapListService";
import { FileNotFoundError } from "../../Upload/FileNotFoundError";
import type { FileSystemInterface } from "../../Upload/FileSystemInterface";
import type { WebHookService } from "../WebHookService";

type ReadWamFile = (wamFilePath: string, domain: string) => Promise<unknown>;

function createReadWamFile(readError: unknown): ReadWamFile {
    const fileSystem = {
        readFileAsString: vi.fn().mockRejectedValue(readError),
    } as unknown as FileSystemInterface;
    const service = new MapListService(fileSystem, {} as unknown as WebHookService);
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
    it.each(["next read", "shutdown"])("uses the latest WAM on %s even with a valid old cache", async (when) => {
        const wam = { version: "2.0.0", mapUrl: "old.tmj", areas: [], entities: {}, entityCollections: [] };
        let cache = JSON.stringify({ version: WAMVersionHash, maps: { "room.wam": { mapUrl: wam.mapUrl } } });
        const callWebHook = vi.fn();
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
        const service = new MapListService(
            storage as unknown as FileSystemInterface,
            { callWebHook } as unknown as WebHookService
        );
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
        const callWebHook = vi.fn();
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
        const service = new MapListService(
            storage as unknown as FileSystemInterface,
            { callWebHook } as unknown as WebHookService
        );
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
        const callWebHook = vi.fn();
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
        const service = new MapListService(
            storage as unknown as FileSystemInterface,
            { callWebHook } as unknown as WebHookService
        );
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
