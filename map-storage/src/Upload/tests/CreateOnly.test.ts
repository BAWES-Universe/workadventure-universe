import { once } from "node:events";
import { promises as fs } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import archiver from "archiver";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListObjectsV2Command, S3, S3ServiceException } from "@aws-sdk/client-s3";

const { getOrLoadGameMap, getGameMap, getUnsavedWam, clearAfterUpload, refresh, keepUnsaved, markPendingPatch } =
    vi.hoisted(() => {
        process.env.API_URL = "localhost:50051";
        process.env.PUSHER_URL = "http://localhost";
        process.env.MAP_STORAGE_API_TOKEN = "test";
        process.env.AUTHENTICATION_TOKEN = "test";
        process.env.USE_DOMAIN_NAME_IN_PATH = "false";
        return {
            getOrLoadGameMap: vi.fn(),
            getGameMap: vi.fn(),
            getUnsavedWam: vi.fn(),
            clearAfterUpload: vi.fn(),
            refresh: vi.fn().mockResolvedValue(undefined),
            keepUnsaved: vi.fn(),
            markPendingPatch: vi.fn(),
        };
    });
vi.mock("../../Services/Authentication", () => ({
    passportAuthenticator: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../Services/UploadDetector", () => ({ uploadDetector: { refresh } }));
vi.mock("../../MapsManager", () => ({
    mapsManager: {
        getOrLoadGameMap,
        getGameMap,
        getUnsavedWam,
        clearAfterUpload,
        getLoadedMaps: () => [],
        hasResidentMap: (key: string) => Promise.resolve(Boolean(getGameMap(key))),
        markPendingPatch,
        reconcilePendingPatch: vi.fn(),
        distrustFile: vi.fn(),
        keepUnsaved,
        withUnsaved: (_key: string, stored: string) => Promise.resolve(stored),
        keepWhileReplacing: () => Promise.resolve({ copy: "", drop: () => Promise.resolve() }),
    },
}));
vi.mock("../../fileSystem", () => ({ fileSystem: {} }));

import { MapValidator } from "@workadventure/map-editor/src/GameMap/MapValidator";
import { editionLocks, withDirectoryChange } from "../../Services/EditionLocks";
import * as s3Client from "../../Services/S3Client";
import type { MapListService } from "../../Services/MapListService";
import { UploadController } from "../UploadController";
import { DiskFileSystem } from "../DiskFileSystem";
import { S3FileSystem } from "../S3FileSystem";

const key = "rooms/a/map.wam";
const blank = { version: "2.0.0", mapUrl: "./map.tmj", areas: [], entities: {}, entityCollections: [] };
let server: Server | undefined;
async function listen(app: express.Express) {
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    return `http://127.0.0.1:${address.port}`;
}
afterEach(() => {
    // Some cases start none.
    server?.close();
    server?.closeAllConnections();
    server = undefined;
});

describe("WAM writes", () => {
    let directory: string;
    let disk: DiskFileSystem;
    let url: string;
    const updateWAMFileInCache = vi.fn().mockResolvedValue(undefined);
    const queueRemovalRepairs = vi.fn().mockResolvedValue(undefined);
    const noteUnrepaired = vi.fn().mockResolvedValue(undefined);
    beforeEach(async () => {
        vi.clearAllMocks();
        getGameMap.mockReset();
        getUnsavedWam.mockReset();
        clearAfterUpload.mockReset();
        directory = await mkdtemp(path.join(os.tmpdir(), "create-only-"));
        disk = new DiskFileSystem(directory);
        const app = express();
        app.use(express.json({ type: ["application/json", "application/json-patch+json"] }));
        new UploadController(app, disk, {
            updateWAMFileInCache,
            generateCacheFile: vi.fn().mockResolvedValue(undefined),
            queueRemovalRepairs,
            noteUnrepaired,
            whileWriting: (_domain: string, _path: string, write: () => Promise<unknown>) => write(),
        } as unknown as MapListService);
        url = `${await listen(app)}/${key}`;
    });
    afterEach(async () => rm(directory, { force: true, recursive: true }));

    function put(mapUrl: string, extraHeaders: Record<string, string> = { "If-None-Match": "*" }) {
        return fetch(url, {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...extraHeaders },
            body: JSON.stringify({ ...blank, mapUrl }),
        });
    }

    it("leaves the existing bytes and editor cache untouched when a late create arrives", async () => {
        const edited = JSON.stringify(
            {
                ...blank,
                entities: { chair: { x: 12, y: 8, prefabRef: { id: "chair", collectionName: "office" } } },
                areas: [{ id: "1", name: "portal", x: 0, y: 0, width: 32, height: 32, visible: true, properties: [] }],
            },
            null,
            2
        );
        await disk.writeStringAsFile(key, edited);
        expect((await put("./blank.tmj")).status).toBe(412);
        expect(await disk.readFileAsString(key)).toBe(edited);
        expect(refresh).not.toHaveBeenCalled();
        expect(updateWAMFileInCache).not.toHaveBeenCalled();
        // Another room's content is in the way, so nothing of this request's can be missing from the list.
        expect(queueRemovalRepairs).not.toHaveBeenCalled();
    });

    it("checks the map list when a refused create finds exactly its own content", async () => {
        // As when the store's client retries a write whose reply it lost.
        await disk.writeStringAsFile(key, JSON.stringify({ ...blank, mapUrl: "./blank.tmj" }));
        expect((await put("./blank.tmj")).status).toBe(412);
        expect(queueRemovalRepairs).toHaveBeenCalledWith(expect.any(String), [key]);
    });

    it.each([true, false])("patches only the URL on the latest copy (loaded: %s)", async (loaded) => {
        const latest = {
            ...blank,
            lastCommandId: "edit",
            entities: { chair: { x: 12, y: 8, prefabRef: { id: "chair", collectionName: "office" } } },
            areas: [
                {
                    id: "1",
                    name: "portal",
                    x: 0,
                    y: 0,
                    width: 32,
                    height: 32,
                    visible: true,
                    properties: [{ id: "door", type: "exit", url: "./next.wam", areaName: "start" }],
                    futureArea: { nested: true },
                },
            ],
            vendor: { extra: true },
            extraField: "leave alone",
        };
        const dirty = structuredClone(latest);
        dirty.lastCommandId = "dirty edit";
        delete (dirty as Partial<typeof latest>).extraField;
        delete (dirty.areas[0] as Partial<(typeof latest.areas)[0]>).futureArea;
        await disk.writeStringAsFile(key, JSON.stringify(latest));
        if (loaded) getUnsavedWam.mockReturnValueOnce(dirty);
        const response = await fetch(loaded ? url.replace("rooms/a", "rooms//a") : url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./new.tmj" }]),
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(await disk.readFileAsString(key))).toEqual({
            ...latest,
            lastCommandId: loaded ? "dirty edit" : "edit",
            mapUrl: "./new.tmj",
        });
        expect(getUnsavedWam).toHaveBeenCalledWith(key, JSON.stringify(latest));
        expect(clearAfterUpload).toHaveBeenCalledWith(key);
    });

    it("uses the exact S3 editor key and acknowledges a durable patch even if the map list stalls", async () => {
        const bucket = vi.spyOn(s3Client, "hasS3Bucket").mockReturnValue(true);
        const locks = vi.spyOn(editionLocks, "waitForLock");
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
            finish = resolve;
        });
        updateWAMFileInCache.mockReturnValueOnce(pending);
        try {
            await disk.writeStringAsFile(key, JSON.stringify(blank));
            const response = await fetch(url.replace("rooms/a", "rooms//a"), {
                method: "PATCH",
                headers: { "Content-Type": "application/json-patch+json" },
                body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./new.tmj" }]),
                signal: AbortSignal.timeout(2000),
            });
            expect(response.status).toBe(200);
            expect(locks).toHaveBeenCalledWith("rooms//a/map.wam", expect.any(Function));
            expect(updateWAMFileInCache).toHaveBeenCalledOnce();
            expect(JSON.parse(await disk.readFileAsString(key))).toMatchObject({ mapUrl: "./new.tmj" });
        } finally {
            finish();
            locks.mockRestore();
            bucket.mockRestore();
        }
    });

    it("answers a map switch after the map list has it, when the list is quick", async () => {
        let listed = false;
        updateWAMFileInCache.mockImplementationOnce(async () => {
            await delay(100);
            listed = true;
        });
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./new.tmj" }]),
        });
        expect(response.status).toBe(200);
        expect(listed).toBe(true);
    });

    it("notes in the map list an entry it could not update after a PATCH", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        updateWAMFileInCache.mockRejectedValueOnce(new Error("offline"));
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./new.tmj" }]),
        });
        expect(response.status).toBe(200);
        // Before the write, once it is written, and again for the update that failed.
        expect(noteUnrepaired).toHaveBeenCalledTimes(3);
        expect(noteUnrepaired).toHaveBeenLastCalledWith(expect.any(String), `/${key}`);
    });

    it("marks the map list before it writes a map switch, and again once it is written", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        let before: string | undefined;
        let after: string | undefined;
        noteUnrepaired
            .mockImplementationOnce(async () => {
                before = await disk.readFileAsString(key);
            })
            .mockImplementationOnce(async () => {
                after = await disk.readFileAsString(key);
            });
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./new.tmj" }]),
        });
        expect(response.status).toBe(200);
        expect(before).toBe(JSON.stringify(blank));
        // A reader of the list can have cleared the first mark while the file was still the old one.
        expect(after).toContain("./new.tmj");
    });

    it("saves any other PATCH even when the map list cannot take it, and notes it", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        updateWAMFileInCache.mockRejectedValueOnce(new Error("offline"));
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        let before: string | undefined;
        noteUnrepaired.mockImplementationOnce(async () => {
            before = await disk.readFileAsString(key);
        });
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "add", path: "/metadata", value: { name: "Lobby" } }]),
        });
        expect(response.status).toBe(200);
        // Before the write: a process killed with the file written and the list not leaves a note behind.
        expect(before).toBe(JSON.stringify(blank));
        expect(noteUnrepaired).toHaveBeenLastCalledWith(expect.any(String), `/${key}`);
    });

    it("refuses a room file name that ends in a slash", async () => {
        const response = await fetch(url + "/", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(blank),
        });
        expect(response.status).toBe(400);
        await expect(disk.readFileAsString(key)).rejects.toThrow();
    });

    function cacheOldMap() {
        const oldMap = { getGameMapAreas: () => undefined };
        getGameMap.mockReturnValue(oldMap);
        getOrLoadGameMap.mockResolvedValue(oldMap);
        getUnsavedWam.mockReturnValue(blank);
        clearAfterUpload.mockImplementation((cleared: string) => {
            if (cleared !== key) return;
            getGameMap.mockReturnValue(undefined);
            getUnsavedWam.mockReturnValue(undefined);
        });
    }

    it("retires the loaded WAM under the edit lock on DELETE before a new create", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        cacheOldMap();
        const lock = vi.spyOn(editionLocks, "waitForLock");
        try {
            expect((await fetch(url, { method: "DELETE" })).status).toBe(204);
            expect(lock).toHaveBeenCalledWith(key, expect.any(Function));
            expect(lock.mock.invocationCallOrder[0]).toBeLessThan(getOrLoadGameMap.mock.invocationCallOrder[0]);
            expect(await disk.exist(key)).toBe(false);
            expect(getGameMap(key)).toBeUndefined();
            expect((await put("./recreated.tmj")).status).toBe(200);
        } finally {
            lock.mockRestore();
        }
    });

    it("preserves a ZIP replacement on a subsequent URL patch before the refresh relay arrives", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        cacheOldMap();
        const replacement = {
            ...blank,
            areas: [{ id: "2", name: "new", x: 0, y: 0, width: 32, height: 32, visible: true, properties: [] }],
        };
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(JSON.stringify(replacement), { name: "map.wam" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        const lock = vi.spyOn(editionLocks, "hold");
        try {
            const upload = await fetch(new URL("/upload", url), { method: "POST", body });
            expect(upload.status).toBe(200);
            expect(lock).toHaveBeenCalledWith(key);
            expect(getGameMap(key)).toBeUndefined();
            const patch = await fetch(url, {
                method: "PATCH",
                headers: { "Content-Type": "application/json-patch+json" },
                body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./other.tmj" }]),
            });
            expect(patch.status).toBe(200);
            expect(JSON.parse(await disk.readFileAsString(key))).toEqual({ ...replacement, mapUrl: "./other.tmj" });
        } finally {
            lock.mockRestore();
        }
    });

    it("removes nothing for a ZIP whose room cannot be replaced safely", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        await disk.writeStringAsFile("rooms/a/old.tmj", "old map");
        vi.spyOn(disk, "assertCanUpdate").mockRejectedValueOnce(new Error("does not honour If-Match"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const response = await upload("map.wam", JSON.stringify({ ...blank, mapUrl: "./new.tmj" }));
            expect(response.status).toBe(500);
            expect(await disk.readFileAsString("rooms/a/old.tmj")).toBe("old map");
            expect(await disk.readFileAsString(key)).toBe(JSON.stringify(blank));
        } finally {
            quiet.mockRestore();
        }
    });

    const refusal = () => Object.assign(new Error("PreconditionFailed"), { $metadata: { httpStatusCode: 412 } });
    const replacing = JSON.stringify({ ...blank, mapUrl: "./new.tmj" });

    it("removes nothing when the store refuses a room the ZIP replaces", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        await disk.writeStringAsFile("rooms/a/old.tmj", "old map");
        vi.spyOn(disk, "writeStringAsFile").mockRejectedValueOnce(refusal());
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

        expect((await upload("map.wam", replacing)).status).toBe(500);
        quiet.mockRestore();

        expect(await disk.readFileAsString("rooms/a/old.tmj")).toBe("old map");
        expect(await disk.readFileAsString(key)).toBe(JSON.stringify(blank));
    });

    const tiles: [string, string][] = [
        ["old.png", "new tiles"],
        ["more/new.png", "more tiles"],
    ];
    const asItWas = async () => {
        expect(await disk.readFileAsString(key)).toBe(JSON.stringify(blank));
        expect(await disk.readFileAsString("rooms/a/old.png")).toBe("old tiles");
    };
    const roomWithTiles = async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        await disk.writeStringAsFile("rooms/a/old.png", "old tiles");
    };

    it("has every file a room will name in place before it writes the room", async () => {
        await roomWithTiles();
        const write = disk.writeStringAsFile.bind(disk);
        let found: string[] = [];
        vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(async (file, content) => {
            // What a server that stops right after this write leaves behind.
            found = [
                await disk.readFileAsString("rooms/a/old.png"),
                await disk.readFileAsString("rooms/a/more/new.png"),
            ];
            await write(file, content);
        });

        expect((await upload("map.wam", replacing, ...tiles)).status).toBe(200);

        expect(found).toEqual(["old tiles", "more tiles"]);
        expect(await disk.readFileAsString("rooms/a/old.png")).toBe("new tiles");
    });

    it("leaves a file under a new name that another upload wrote meanwhile", async () => {
        await roomWithTiles();
        vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(async () => {
            // Another map-storage on the same store, between this upload's files and its room.
            await disk.writeByteArrayAsFile("rooms/a/more/new.png", new TextEncoder().encode("their tiles"));
            throw refusal();
        });
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

        expect((await upload("map.wam", replacing, ...tiles)).status).toBe(500);
        quiet.mockRestore();

        expect(await disk.readFileAsString("rooms/a/more/new.png")).toBe("their tiles");
        await asItWas();
    });

    it("lets no change of the folder in until the ZIP is all there", async () => {
        await roomWithTiles();
        const clear = disk.deleteFilesExceptWAM.bind(disk);
        let change: Promise<void> | undefined;
        let found: boolean | undefined;
        vi.spyOn(disk, "deleteFilesExceptWAM").mockImplementationOnce((folder, files, removed) => {
            // Asked for while the upload is clearing the folder: it gets its turn when the upload lets go.
            change = withDirectoryChange(["rooms/a"], async () => {
                found = await disk.exist("rooms/a/new.wam");
            });
            return clear(folder, files, removed);
        });

        const added: [string, string] = ["new.wam", replacing];
        expect((await upload("map.wam", replacing, ...tiles, added)).status).toBe(200);
        await change;

        expect(found).toBe(true);
    });

    it.each(["the store refuses the room", "a new file cannot be written"])(
        "leaves the folder as it was when %s",
        async (why) => {
            await roomWithTiles();
            if (why === "a new file cannot be written")
                vi.spyOn(disk, "writeFile").mockRejectedValueOnce(new Error("disk full"));
            else vi.spyOn(disk, "writeStringAsFile").mockRejectedValueOnce(refusal());
            const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

            expect((await upload("map.wam", replacing, ...tiles)).status).toBe(500);
            quiet.mockRestore();

            await asItWas();
        }
    );

    it("keeps the new files while the room's write can still land", async () => {
        const checks = UploadController.lateWriteChecksMs;
        UploadController.lateWriteChecksMs = [];
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await roomWithTiles();
            vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(() => {
                vi.spyOn(disk, "readFileAsString").mockRejectedValueOnce(new Error("store away"));
                return Promise.reject(new Error("reply lost"));
            });

            expect((await upload("map.wam", replacing, ...tiles)).status).toBe(500);

            expect(await disk.readFileAsString("rooms/a/more/new.png")).toBe("more tiles");
        } finally {
            // eslint-disable-next-line require-atomic-updates
            UploadController.lateWriteChecksMs = checks;
            quiet.mockRestore();
        }
    });

    it("never takes out another upload of the same ZIP when its own write was lost", async () => {
        const checks = UploadController.lateWriteChecksMs;
        UploadController.lateWriteChecksMs = [200];
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await disk.writeStringAsFile(key, JSON.stringify(blank));
            const write = disk.writeStringAsFile.bind(disk);
            const written: string[] = [];
            vi.spyOn(disk, "writeStringAsFile").mockImplementation((file, content) => {
                written.push(content);
                if (written.length > 1) return write(file, content);
                vi.spyOn(disk, "readFileAsString").mockRejectedValueOnce(new Error("store away"));
                return Promise.reject(new Error("reply lost"));
            });
            expect((await upload("map.wam", replacing)).status).toBe(500);
            // The same ZIP through another map-storage, which knows nothing of the watch above.
            await write(key, JSON.stringify(blank));
            expect((await upload("map.wam", replacing)).status).toBe(200);
            const [first, second] = written;
            expect(second).not.toBe(first);
            expect(JSON.parse(second)).toEqual(JSON.parse(first));
        } finally {
            // eslint-disable-next-line require-atomic-updates
            UploadController.lateWriteChecksMs = checks;
            quiet.mockRestore();
        }
    });

    it("replaces an old file with a folder that holds a room", async () => {
        await disk.writeStringAsFile("rooms/a/level", "a file, not a folder");

        expect((await upload("level/map.wam", replacing)).status).toBe(200);

        expect(await disk.readFileAsString("rooms/a/level/map.wam")).toBe(replacing);
    });

    it("takes in a folder under the name an old file had", async () => {
        await disk.writeStringAsFile("rooms/a/more", "a file, not a folder");

        expect((await upload("map.wam", replacing, ["more/new.png", "more tiles"])).status).toBe(200);

        expect(await disk.readFileAsString("rooms/a/more/new.png")).toBe("more tiles");
    });

    it.each(["another room is refused", "the removal fails"])("puts a replaced room back when %s", async (why) => {
        const other = "rooms/a/two.wam";
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        await disk.writeStringAsFile(other, JSON.stringify(blank));
        if (why === "the removal fails") {
            vi.spyOn(disk, "deleteFilesExceptWAM").mockRejectedValueOnce(new Error("store away"));
        } else {
            const write = disk.writeStringAsFile.bind(disk);
            vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(write).mockRejectedValueOnce(refusal());
        }
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

        expect((await upload("map.wam", replacing, ["two.wam", replacing])).status).toBe(500);
        quiet.mockRestore();

        expect(await disk.readFileAsString(key)).toBe(JSON.stringify(blank));
        expect(await disk.readFileAsString(other)).toBe(JSON.stringify(blank));
    });

    it.each(["at once", "late"])("puts a room back when its write lands %s but is never confirmed", async (when) => {
        const checks = UploadController.lateWriteChecksMs;
        UploadController.lateWriteChecksMs = [50, 50];
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await disk.writeStringAsFile(key, JSON.stringify(blank));
            const write = disk.writeStringAsFile.bind(disk);
            const read = disk.readFileAsString.bind(disk);
            let land: () => Promise<void> = () => Promise.resolve();
            vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(async (file, content) => {
                land = () => write(file, content);
                if (when === "at once") await land();
                // Neither the reply nor the read-back that follows gets through.
                vi.spyOn(disk, "readFileAsString").mockRejectedValueOnce(new Error("store away"));
                throw new Error("reply lost");
            });

            expect((await upload("map.wam", replacing)).status).toBe(500);
            if (when === "late") await land();

            await vi.waitFor(async () => expect(await read(key)).toBe(JSON.stringify(blank)));
        } finally {
            // eslint-disable-next-line require-atomic-updates
            UploadController.lateWriteChecksMs = checks;
            quiet.mockRestore();
        }
    });

    it("fails a ZIP, and puts the room back, when an old file cannot be removed", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        await disk.writeStringAsFile("rooms/a/old.tmj", "old map");
        const unlink = fs.unlink.bind(fs);
        // Only the old file refuses: other removals, like a temporary file's, go through.
        vi.spyOn(fs, "unlink").mockImplementation(async (file) => {
            if (String(file).endsWith("old.tmj")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
            await unlink(file);
        });
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

        expect((await upload("map.wam", replacing)).status).toBe(500);
        quiet.mockRestore();

        expect(await disk.readFileAsString(key)).toBe(JSON.stringify(blank));
    });

    it("lets no edit of a replaced room come between the removal and the write", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        const replacement = JSON.stringify({ ...blank, mapUrl: "./new.tmj" });
        const clear = disk.deleteFilesExceptWAM.bind(disk);
        let edit: Promise<void> | undefined;
        let seen: string | undefined;
        vi.spyOn(disk, "deleteFilesExceptWAM").mockImplementationOnce(async (...args) => {
            edit = editionLocks.waitForLock(key, async () => {
                seen = await disk.readFileAsString(key);
            });
            await clear(...args);
        });

        expect((await upload("map.wam", replacement)).status).toBe(200);
        await edit;
        expect(seen?.trimEnd()).toBe(replacement);
    });

    it("frees the rooms it holds when the removal fails", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        vi.spyOn(disk, "deleteFilesExceptWAM").mockRejectedValueOnce(new Error("store away"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            expect((await upload("map.wam", JSON.stringify(blank))).status).toBe(500);
            let edited = false;
            await editionLocks.waitForLock(key, () => {
                edited = true;
                return Promise.resolve();
            });
            expect(edited).toBe(true);
        } finally {
            quiet.mockRestore();
        }
    });

    it("keeps watching a lost write of an open room, and tells of it only once it lands", async () => {
        const checks = UploadController.lateWriteChecksMs;
        UploadController.lateWriteChecksMs = [100];
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await disk.writeStringAsFile(key, JSON.stringify(blank));
            getGameMap.mockReturnValue({ getWam: () => blank });
            const write = disk.writeStringAsFile.bind(disk);
            let late: (() => Promise<void>) | undefined;
            vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce((file, content) => {
                late = () => write(file, content);
                return Promise.reject(new Error("reply lost"));
            });
            expect((await put("./late.tmj", {})).status).toBe(500);
            refresh.mockClear();
            await late?.();
            await delay(300);
            expect(refresh).toHaveBeenCalledOnce();
        } finally {
            quiet.mockRestore();
            // eslint-disable-next-line require-atomic-updates
            UploadController.lateWriteChecksMs = checks;
        }
    });

    it("only creates a room that a ZIP supplies for the first time", async () => {
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(JSON.stringify(blank), { name: "map.wam" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        // Another writer creates the room after it was looked for.
        const theirs = JSON.stringify({ ...blank, mapUrl: "./theirs.tmj" });
        const create = disk.writeStringAsFileIfAbsent.bind(disk);
        vi.spyOn(disk, "writeStringAsFileIfAbsent").mockImplementationOnce(async (file, content) => {
            await disk.writeStringAsFile(file, theirs);
            return create(file, content);
        });
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            expect((await fetch(new URL("/upload", url), { method: "POST", body })).status).toBe(500);
            expect(await disk.readFileAsString(key)).toBe(theirs);
        } finally {
            quiet.mockRestore();
        }
    });

    it("takes a create whose reply was lost as done when the file is there", async () => {
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(JSON.stringify(blank), { name: "map.wam" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        const create = disk.writeStringAsFileIfAbsent.bind(disk);
        vi.spyOn(disk, "writeStringAsFileIfAbsent").mockImplementationOnce(async (file, content) => {
            await create(file, content);
            throw new Error("reply lost");
        });

        expect((await fetch(new URL("/upload", url), { method: "POST", body })).status).toBe(200);
        expect(refresh).toHaveBeenCalledOnce();
    });

    async function upload(name: string, content: string, ...more: [string, string][]) {
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        for (const [entry, data] of [[name, content], ...more]) archive.append(data, { name: entry });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        return fetch(new URL("/upload", url), { method: "POST", body });
    }

    it("takes a room made from a map as done when only the reply was lost", async () => {
        const create = disk.writeStringAsFileIfAbsent.bind(disk);
        vi.spyOn(disk, "writeStringAsFileIfAbsent").mockImplementationOnce(async (file, content) => {
            await create(file, content);
            throw new Error("reply lost");
        });
        // Only the generated room matters here: the map itself is taken as valid.
        const valid = vi.spyOn(MapValidator.prototype, "validateStringMap").mockResolvedValue({ ok: true } as never);
        const map = JSON.stringify({ layers: [], tilesets: [] });

        expect((await upload("map.tmj", map)).status).toBe(200);
        valid.mockRestore();
        expect(await disk.exist(key)).toBe(true);
    });

    it("stops watching a create whose reply was lost once a retry makes the room", async () => {
        const checks = UploadController.lateWriteChecksMs;
        UploadController.lateWriteChecksMs = [200];
        try {
            const watch = vi.spyOn(
                UploadController.prototype as unknown as { announceIfItLands: () => void },
                "announceIfItLands"
            );
            vi.spyOn(disk, "writeStringAsFileIfAbsent").mockRejectedValueOnce(new Error("reply lost"));
            expect((await upload("map.wam", JSON.stringify(blank))).status).toBe(500);
            expect(watch).toHaveBeenCalledOnce();
            expect((await upload("map.wam", JSON.stringify(blank))).status).toBe(200);
            refresh.mockClear();
            await delay(400);
            expect(refresh).not.toHaveBeenCalled();
        } finally {
            // eslint-disable-next-line require-atomic-updates
            UploadController.lateWriteChecksMs = checks;
        }
    });

    it("takes a conditional PUT whose reply was lost as done when the file is there", async () => {
        const create = disk.writeStringAsFileIfAbsent.bind(disk);
        vi.spyOn(disk, "writeStringAsFileIfAbsent").mockImplementationOnce(async (file, content) => {
            await create(file, content);
            throw new Error("reply lost");
        });

        expect((await put("./blank.tmj")).status).toBe(200);
        expect(refresh).toHaveBeenCalledOnce();
        // Asked again, the file is simply there: the same content is not a second create.
        expect((await put("./blank.tmj")).status).toBe(412);
    });

    it.each(["map.wam", "map.tmj"])("leaves a room deleted during a ZIP upload deleted (%s)", async (name) => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        const valid = vi.spyOn(MapValidator.prototype, "validateStringMap").mockResolvedValue({ ok: true } as never);
        const remove = () => rm(path.join(directory, key));
        if (name.endsWith(".wam")) {
            // Deleted between the look at the folder and the room's write.
            keepUnsaved.mockImplementationOnce(remove);
        } else {
            const clear = disk.deleteFilesExceptWAM.bind(disk);
            vi.spyOn(disk, "deleteFilesExceptWAM").mockImplementationOnce(async (...args) => {
                await clear(...args);
                await remove();
            });
        }

        const content = name.endsWith(".wam") ? JSON.stringify(blank) : JSON.stringify({ layers: [], tilesets: [] });
        const response = await upload(name, content);
        expect(response.status).toBe(name.endsWith(".wam") ? 500 : 200);
        expect(await disk.exist(key)).toBe(false);
        valid.mockRestore();
    });

    it.each(["map.wam", "map.tmj"])(
        "makes no blank room beside one the ZIP brings, even if that write fails (%s first)",
        async (first) => {
            const checks = UploadController.lateWriteChecksMs;
            UploadController.lateWriteChecksMs = [];
            const valid = vi
                .spyOn(MapValidator.prototype, "validateStringMap")
                .mockResolvedValue({ ok: true } as never);
            const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
            const create = vi.spyOn(disk, "writeStringAsFileIfAbsent").mockRejectedValueOnce(new Error("store away"));
            try {
                const files: [string, string][] = [
                    ["map.wam", JSON.stringify(blank)],
                    ["map.tmj", JSON.stringify({ layers: [], tilesets: [] })],
                ];
                if (first === "map.tmj") files.reverse();
                const [[name, content], other] = files;
                expect((await upload(name, content, other)).status).toBe(500);
                expect(await disk.exist(key)).toBe(false);
                expect(create).toHaveBeenCalledOnce();
            } finally {
                // eslint-disable-next-line require-atomic-updates
                UploadController.lateWriteChecksMs = checks;
                quiet.mockRestore();
                valid.mockRestore();
            }
        }
    );

    it("lets go of a room another map-storage removed, when its switch of map is refused", async () => {
        await disk.writeStringAsFile(key, JSON.stringify(blank));
        getGameMap.mockReturnValue({ getWam: () => blank });
        vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(async () => {
            await rm(path.join(directory, key));
            throw Object.assign(new Error("PreconditionFailed"), { $metadata: { httpStatusCode: 412 } });
        });
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./other.tmj" }]),
        });
        quiet.mockRestore();

        expect(response.status).toBe(500);
        expect(keepUnsaved).toHaveBeenCalledWith(key);
        expect(clearAfterUpload).toHaveBeenCalledWith(key);
        expect(markPendingPatch).not.toHaveBeenCalled();
    });

    it("makes the room again from an uploaded map when the copy in memory is of a removed one", async () => {
        const valid = vi.spyOn(MapValidator.prototype, "validateStringMap").mockResolvedValue({ ok: true } as never);
        getGameMap.mockReturnValue({ getWam: () => blank });

        expect((await upload("map.tmj", JSON.stringify({ layers: [], tilesets: [] }))).status).toBe(200);
        valid.mockRestore();

        expect(await disk.exist(key)).toBe(true);
        expect(keepUnsaved).toHaveBeenCalledWith(key);
        expect(clearAfterUpload).toHaveBeenCalledWith(key);
        expect(refresh).toHaveBeenCalled();
    });

    it("refuses to replace a loaded map even if its file is currently absent", async () => {
        getGameMap.mockReturnValueOnce({ getWam: () => blank });
        expect((await put("./blank.tmj")).status).toBe(412);
        expect(await disk.exist(key)).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
    });

    it("applies the same condition to multipart uploads", async () => {
        await disk.writeStringAsFile(key, "edited");
        const body = new FormData();
        body.append("file", new Blob([JSON.stringify(blank)]), "map.wam");
        const response = await fetch(url, { method: "PUT", headers: { "If-None-Match": "*" }, body });
        expect(response.status).toBe(412);
        expect(await disk.readFileAsString(key)).toBe("edited");
    });

    it("lets one creator win, rejects unsupported conditions and still permits normal PUT", async () => {
        const names = ["./one.tmj", "./two.tmj"];
        const statuses = await Promise.all(names.map(async (name) => (await put(name)).status));
        expect([...statuses].sort()).toEqual([200, 412]);
        expect((await put("./bad.tmj", { "If-None-Match": '"etag"' })).status).toBe(400);
        expect(await disk.readFileAsString(key)).toBe(
            JSON.stringify({ ...blank, mapUrl: names[statuses.indexOf(200)] })
        );
        expect((await put("./replace.tmj", {})).status).toBe(200);
        expect(await disk.readFileAsString(key)).toBe(JSON.stringify({ ...blank, mapUrl: "./replace.tmj" }));
    });

    it("has one winner on disk even without the HTTP process lock", async () => {
        const contents = ["first", "second", "third", "fourth"];
        const results = await Promise.all(contents.map((body) => disk.writeStringAsFileIfAbsent(key, body)));
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await disk.readFileAsString(key)).toBe(contents[results.indexOf(true)]);
        expect(await readdir(path.join(directory, "rooms/a"))).toEqual(["map.wam"]);
    });

    it("leaves no partial file when the disk cannot publish a complete one", async () => {
        const link = vi.spyOn(fs, "link").mockRejectedValueOnce(new Error("link unsupported"));
        try {
            await expect(disk.writeStringAsFileIfAbsent(key, "new")).rejects.toThrow("link unsupported");
            expect(await readdir(path.join(directory, "rooms/a"))).toEqual([]);
        } finally {
            link.mockRestore();
        }
    });
});
describe("S3 conditional write", () => {
    it.each([
        { head: 200, put: 200, created: false },
        { head: 404, put: 200, created: true },
        { head: 404, put: 412, created: false },
        { head: 503, put: 200, created: undefined },
        { head: 404, put: 503, created: undefined },
    ])("HEAD $head, PUT $put", async ({ head, put, created }) => {
        // The real SDK against a disposable HTTP endpoint. Check the condition reaches the wire.
        const app = express();
        const condition = vi.fn();
        app.head(`/bucket/${key}`, (_req, res) => res.status(head).end());
        app.put(`/bucket/${key}`, (req, res) => {
            condition(req.header("If-None-Match"));
            res.status(put).end();
        });
        // The scratch key of the bucket check: a bucket that honours conditions.
        const scratch = new Set<string>();
        app.use((req, res) => {
            const found = scratch.has(req.path);
            if (req.method === "PUT") {
                req.resume();
                if (found && (req.header("If-None-Match") || req.header("If-Match") !== '"v"')) {
                    return void res.status(412).end();
                }
                scratch.add(req.path);
                return void res.set("ETag", '"v"').status(200).end();
            }
            if (req.method === "DELETE") return void res.status(204).end();
            if (!found) return void res.status(404).end();
            res.writeHead(200, { ETag: '"v"' }).end(req.method === "HEAD" ? "" : "{}");
        });
        const s3 = new S3({
            endpoint: await listen(app),
            region: "us-east-1",
            credentials: { accessKeyId: "test", secretAccessKey: "test" },
            forcePathStyle: true,
            maxAttempts: 1,
        });
        try {
            const create = new S3FileSystem(s3, "bucket").writeStringAsFileIfAbsent(key, "{}");
            if (created === undefined) await expect(create).rejects.toThrow();
            else await expect(create).resolves.toBe(created);
            if (head === 404) expect(condition).toHaveBeenCalledWith("*");
            else expect(condition).not.toHaveBeenCalled();
        } finally {
            s3.destroy();
        }
    });
});

it("moves a room whose address has spaces and non-English letters aside on S3", async () => {
    const folder = "rooms/my room é ساحة 100%+1";
    const objects = new Set([`${folder}/map.wam`]);
    const app = express();
    app.use((req, res) => {
        if (req.method === "GET") {
            return void res
                .type("application/xml")
                .send(
                    `<ListBucketResult><IsTruncated>false</IsTruncated>${[...objects]
                        .map((object) => `<Contents><Key>${object}</Key></Contents>`)
                        .join("")}</ListBucketResult>`
                );
        }
        const target = decodeURIComponent(req.path.replace("/bucket/", ""));
        if (req.method === "DELETE") {
            objects.delete(target);
            return void res.status(204).end();
        }
        // S3 URL-decodes the copy source before looking it up.
        const source = decodeURIComponent(String(req.headers["x-amz-copy-source"])).replace(/^bucket\//, "");
        if (!objects.has(source)) return void res.status(404).end();
        objects.add(target);
        res.type("application/xml").send("<CopyObjectResult><ETag>x</ETag></CopyObjectResult>");
    });
    const s3 = new S3({
        endpoint: await listen(app),
        region: "us-east-1",
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
        forcePathStyle: true,
        maxAttempts: 1,
    });
    try {
        await new S3FileSystem(s3, "bucket").move(`${folder}/map.wam`, `${folder}/map.wam.deleted-1`);
        expect([...objects]).toEqual([`${folder}/map.wam.deleted-1`]);
    } finally {
        s3.destroy();
    }
});

describe("S3 answers 404 for more than a missing file", () => {
    const notFound = () =>
        new S3ServiceException({ name: "NotFound", $fault: "client", $metadata: { httpStatusCode: 404 } });

    it.each([
        { listing: "without the key", present: false },
        { listing: "with the key", present: undefined },
        { listing: "failing", present: undefined },
    ])("counts a file as gone only with a listing $listing", async ({ listing, present }) => {
        const send = (command: unknown) => {
            if (!(command instanceof ListObjectsV2Command)) return Promise.reject(notFound());
            if (listing === "failing") return Promise.reject(new Error("NoSuchBucket"));
            return Promise.resolve({ Contents: listing === "with the key" ? [{ Key: key }] : [] });
        };
        const store = new S3FileSystem({ send } as unknown as S3, "bucket");

        if (present === undefined) await expect(store.isFile(key)).rejects.toThrow();
        else await expect(store.isFile(key)).resolves.toBe(present);
    });
});
