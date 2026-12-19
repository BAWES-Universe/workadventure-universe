import path from "node:path";
import { describe, it, vi, expect, beforeEach } from "vitest";
import type { Express, NextFunction, Request, Response } from "express";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
});

vi.mock("../../Services/Authentication", () => ({
    passportAuthenticator: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../Services/UploadDetector", () => ({ uploadDetector: { refresh: vi.fn().mockResolvedValue(undefined) } }));
vi.mock("../../MapsManager", () => ({ mapsManager: {} }));

import { UploadController } from "../UploadController";
import type { FileSystemInterface } from "../FileSystemInterface";
import type { MapListService } from "../../Services/MapListService";
import { uploadDetector } from "../../Services/UploadDetector";

type Handler = (req: Request, res: Response, next: NextFunction) => void;

/** An in-memory file system whose writes take a while, so that overlapping requests really overlap. */
function slowFileSystem() {
    const files = new Map<string, string>();
    // Like a real disk or bucket, a/b and a//b are the same file.
    const key = (virtualPath: string) => path.posix.normalize(virtualPath);
    const writes: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const fileSystem = {
        exist: (virtualPath: string) => Promise.resolve(files.has(key(virtualPath))),
        fileExists: (virtualPath: string) => Promise.resolve(files.has(key(virtualPath))),
        // Like the real stores: the check and the write are one step, decided by the store.
        writeStringAsFileIfAbsent: async (virtualPath: string, content: string) => {
            if (files.has(key(virtualPath))) return false;
            running++;
            maxRunning = Math.max(maxRunning, running);
            writes.push(virtualPath);
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 20);
            });
            files.set(key(virtualPath), content);
            running--;
            return true;
        },
        writeStringAsFile: async (virtualPath: string, content: string) => {
            running++;
            maxRunning = Math.max(maxRunning, running);
            writes.push(virtualPath);
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 20);
            });
            files.set(key(virtualPath), content);
            running--;
        },
        readFileAsString: (virtualPath: string) => Promise.resolve(files.get(key(virtualPath)) ?? ""),
    };
    return { fileSystem: fileSystem as unknown as FileSystemInterface, files, writes, maxRunning: () => maxRunning };
}

function setup() {
    const handlers: { put?: Handler; patch?: Handler } = {};
    const app = {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn((_path: unknown, ...rest: Handler[]) => {
            handlers.patch = rest[rest.length - 1];
        }),
        delete: vi.fn(),
        put: vi.fn((_path: string, ...rest: Handler[]) => {
            handlers.put = rest[rest.length - 1];
        }),
    } as unknown as Express;
    const storage = slowFileSystem();
    const updateWAMFileInCache = vi.fn().mockResolvedValue(undefined);
    new UploadController(app, storage.fileSystem, { updateWAMFileInCache } as unknown as MapListService);
    const put = handlers.put;
    const patch = handlers.patch;
    if (!put) throw new Error("The PUT route was not registered");
    if (!patch) throw new Error("The PATCH route was not registered");
    return { put, patch, updateWAMFileInCache, ...storage };
}

/** Sends one PUT with a JSON body and resolves with the HTTP status the handler answered. */
function send(handler: Handler, path: string, body: unknown, headers: Record<string, string> = {}): Promise<number> {
    return new Promise((resolve, reject) => {
        const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        const req = {
            path,
            url: path,
            hostname: "storage.example.test",
            headers: {},
            body,
            file: undefined,
            is: () => false,
            header: (name: string) => lower[name.toLowerCase()],
        } as unknown as Request;
        let status = 200;
        const res = {
            status(code: number) {
                status = code;
                return res;
            },
            send() {
                resolve(status);
                return res;
            },
            json() {
                resolve(status);
                return res;
            },
        } as unknown as Response;
        handler(req, res, (e?: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
    });
}

describe("PUT upload", () => {
    let ctx: ReturnType<typeof setup>;
    beforeEach(() => {
        // eslint-disable-next-line @typescript-eslint/unbound-method -- a mock created by vi.fn()
        vi.mocked(uploadDetector.refresh).mockClear();
        ctx = setup();
    });

    it("refuses a create-only write (If-None-Match: *) when the file already exists, and leaves it untouched", async () => {
        ctx.files.set("rooms/a/notes.txt", '{"v":"edited"}');
        const status = await send(ctx.put, "/rooms/a/notes.txt", { v: "new" }, { "If-None-Match": "*" });
        expect(status).toBe(412);
        expect(ctx.files.get("rooms/a/notes.txt")).toBe('{"v":"edited"}');
        expect(ctx.writes).toEqual([]);
    });

    it("accepts a create-only write when the file does not exist", async () => {
        const status = await send(ctx.put, "/rooms/a/notes.txt", { v: "new" }, { "If-None-Match": "*" });
        expect(status).toBe(200);
        expect(ctx.files.get("rooms/a/notes.txt")).toBe('{"v":"new"}');
    });

    it("lets exactly one of two overlapping create-only writes win", async () => {
        const [first, second] = await Promise.all([
            send(ctx.put, "/rooms/a/notes.txt", { v: "one" }, { "If-None-Match": "*" }),
            send(ctx.put, "/rooms/a/notes.txt", { v: "two" }, { "If-None-Match": "*" }),
        ]);
        expect([first, second].sort()).toEqual([200, 412]);
        expect(ctx.writes).toHaveLength(1);
        expect(ctx.files.get("rooms/a/notes.txt")).toBe(first === 200 ? '{"v":"one"}' : '{"v":"two"}');
    });

    it("refuses any other If-None-Match value with 400 and writes nothing (it never turns into a plain overwrite)", async () => {
        ctx.files.set("rooms/a/notes.txt", '{"v":"edited"}');
        const values = ['"abc"', 'W/"abc"', '"*"', "*, *", "abc"];
        const statuses = await Promise.all(
            values.map((value) => send(ctx.put, "/rooms/a/notes.txt", { v: "new" }, { "If-None-Match": value }))
        );
        expect(statuses).toEqual(values.map(() => 400));
        expect(ctx.files.get("rooms/a/notes.txt")).toBe('{"v":"edited"}');
        expect(ctx.writes).toEqual([]);
    });

    it("treats a/b and a//b as the same file: their writes are serialized together", async () => {
        await Promise.all([
            send(ctx.put, "/rooms/a/notes.txt", { v: 1 }),
            send(ctx.put, "/rooms//a/notes.txt", { v: 2 }),
        ]);
        expect(ctx.maxRunning()).toBe(1);
    });

    it("still replaces the file when the caller did not ask for create-only", async () => {
        ctx.files.set("rooms/a/notes.txt", '{"v":"old"}');
        const status = await send(ctx.put, "/rooms/a/notes.txt", { v: "new" });
        expect(status).toBe(200);
        expect(ctx.files.get("rooms/a/notes.txt")).toBe('{"v":"new"}');
    });

    it("writes to the same file one at a time", async () => {
        await Promise.all([
            send(ctx.put, "/rooms/a/notes.txt", { v: 1 }),
            send(ctx.put, "/rooms/a/notes.txt", { v: 2 }),
            send(ctx.put, "/rooms/a/notes.txt", { v: 3 }),
        ]);
        expect(ctx.writes).toHaveLength(3);
        expect(ctx.maxRunning()).toBe(1);
    });

    it("does not hold up writes to different files", async () => {
        await Promise.all([
            send(ctx.put, "/rooms/a/notes.txt", { v: 1 }),
            send(ctx.put, "/rooms/b/notes.txt", { v: 2 }),
        ]);
        expect(ctx.maxRunning()).toBe(2);
    });

    it("a PATCH and a PUT of the same WAM file wait for each other, and the file keeps both changes (GPT read of #2260)", async () => {
        const wam = {
            version: "1.0.0",
            mapUrl: "https://maps.example.test/a.tmj",
            entities: {},
            areas: [],
            entityCollections: [],
        };
        ctx.files.set("rooms/a/map.wam", JSON.stringify(wam));
        // The whole-file write is slow (see slowFileSystem). A patch to the same file, written with another spelling of
        // the path, is sent while it is in progress: it must read the file only after the write has landed.
        const [putStatus, patchStatus] = await Promise.all([
            send(ctx.put, "/rooms/a/map.wam", { ...wam, vendor: { note: "from the whole-file write" } }),
            send(ctx.patch, "/rooms//a/map.wam", [
                { op: "replace", path: "/mapUrl", value: "https://maps.example.test/b.tmj" },
            ]),
        ]);
        expect(putStatus).toBe(200);
        expect(patchStatus).toBe(200);
        expect(ctx.maxRunning()).toBe(1); // never two writes of the file at once
        const stored = JSON.parse(ctx.files.get("rooms/a/map.wam") ?? "{}") as {
            mapUrl?: string;
            vendor?: { note?: string };
        };
        expect(stored.mapUrl).toBe("https://maps.example.test/b.tmj");
        expect(stored.vendor?.note).toBe("from the whole-file write"); // the patch read the file AFTER the write landed
    });

    describe("a create-only retry repairs the maps list (CodeRabbit on #2260)", () => {
        const wam = {
            version: "1.0.0",
            mapUrl: "https://maps.example.test/a.tmj",
            entities: {},
            areas: [],
            entityCollections: [],
        };

        it("when the file is already there, the maps list is brought up to date from the stored file, which stays untouched", async () => {
            ctx.files.set("rooms/a/map.wam", JSON.stringify(wam));
            const status = await send(
                ctx.put,
                "/rooms/a/map.wam",
                { ...wam, mapUrl: "https://maps.example.test/other.tmj" },
                { "If-None-Match": "*" }
            );
            expect(status).toBe(412);
            expect(ctx.updateWAMFileInCache).toHaveBeenCalledTimes(1);
            // eslint-disable-next-line @typescript-eslint/unbound-method -- a mock created by vi.fn()
            expect(uploadDetector.refresh).toHaveBeenCalledTimes(1); // like a normal upload of a .wam file
            expect(ctx.updateWAMFileInCache).toHaveBeenCalledWith(
                "storage.example.test",
                "/rooms/a/map.wam",
                expect.objectContaining({ mapUrl: wam.mapUrl })
            );
            expect(ctx.files.get("rooms/a/map.wam")).toBe(JSON.stringify(wam));
            expect(ctx.writes).toEqual([]);
        });

        it("a stored file that is not a valid WAM, or a file that is not a WAM, does not touch the list", async () => {
            ctx.files.set("rooms/a/map.wam", "not json");
            ctx.files.set("rooms/a/notes.txt", "{}");
            expect(await send(ctx.put, "/rooms/a/map.wam", wam, { "If-None-Match": "*" })).toBe(412);
            expect(await send(ctx.put, "/rooms/a/notes.txt", { v: 1 }, { "If-None-Match": "*" })).toBe(412);
            expect(ctx.updateWAMFileInCache).not.toHaveBeenCalled();
        });

        it("a list that cannot be updated still gives the 412", async () => {
            ctx.files.set("rooms/a/map.wam", JSON.stringify(wam));
            ctx.updateWAMFileInCache.mockRejectedValueOnce(new Error("cache write rejected"));
            const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
            expect(await send(ctx.put, "/rooms/a/map.wam", wam, { "If-None-Match": "*" })).toBe(412);
            log.mockRestore();
        });
    });
});
