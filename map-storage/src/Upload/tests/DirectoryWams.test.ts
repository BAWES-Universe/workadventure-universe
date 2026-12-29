import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import archiver from "archiver";
import type { Archiver } from "archiver";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { S3 } from "@aws-sdk/client-s3";
import {
    CopyObjectCommand,
    DeleteObjectCommand,
    DeleteObjectsCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3ServiceException,
    GetObjectCommand,
} from "@aws-sdk/client-s3";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
});
vi.mock("../../Services/Authentication", () => ({
    passportAuthenticator: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("../../Services/UploadDetector", () => ({ uploadDetector: { refresh } }));

import { MapsCacheFileFormat } from "@workadventure/map-editor";
import { fileSystem } from "../../fileSystem";
import { mapsManager } from "../../MapsManager";
import { editionLocks, editionLocksFor, withDirectoryChange, withEditionLocks } from "../../Services/EditionLocks";
import { MapListService } from "../../Services/MapListService";
import { WebHookService } from "../../Services/WebHookService";
import { UploadController } from "../UploadController";
import { DiskFileSystem } from "../DiskFileSystem";
import { isRecoveryCopy } from "../RecoveryCopy";
import { FileNotFoundError } from "../FileNotFoundError";
import type { FileSystemInterface } from "../FileSystemInterface";
import { S3FileSystem } from "../S3FileSystem";

const key = "rooms/a/map.wam";
const sibling = "rooms/a2/map.wam";
const blank = JSON.stringify({ version: "2.0.0", mapUrl: "./map.tmj", areas: [], entities: {}, entityCollections: [] });

describe("folder changes and unsaved edits", () => {
    let server: Server;
    let directory: string;
    let disk: DiskFileSystem;
    let mapList: MapListService;
    let url: string;
    const updateWAMFileInCache = vi.fn().mockResolvedValue(undefined);
    beforeEach(async () => {
        updateWAMFileInCache.mockClear().mockResolvedValue(undefined);
        refresh.mockReset().mockResolvedValue(undefined);
        directory = await mkdtemp(path.join(os.tmpdir(), "wam-folders-"));
        disk = new DiskFileSystem(directory);
        vi.spyOn(fileSystem, "readFileAsString").mockImplementation(disk.readFileAsString.bind(disk));
        vi.spyOn(fileSystem, "writeStringAsFile").mockImplementation(disk.writeStringAsFile.bind(disk));
        vi.spyOn(fileSystem, "isFile").mockImplementation(disk.isFile.bind(disk));
        // Recovery copies stay in the test's own folder.
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockImplementation(disk.writeStringAsFileIfAbsent.bind(disk));
        vi.spyOn(fileSystem, "deleteFiles").mockImplementation(disk.deleteFiles.bind(disk));
        const app = express();
        app.use(express.json());
        mapList = new MapListService(disk, new WebHookService(undefined));
        vi.spyOn(mapList, "updateWAMFileInCache").mockImplementation(updateWAMFileInCache);
        new UploadController(app, disk, mapList);
        server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing server address");
        url = `http://127.0.0.1:${address.port}`;
    });
    afterEach(async () => {
        for (const loaded of mapsManager.getLoadedMaps()) mapsManager.clearAfterUpload(loaded);
        server.close();
        server.closeAllConnections();
        vi.restoreAllMocks();
        await rm(directory, { recursive: true, force: true });
    });

    /* eslint-disable no-await-in-loop -- each case reuses the same files */
    it.each(["disk", "s3"])("leaves recovery copies in place when a ZIP replaces the folder (%s)", async (store) => {
        const copies = ["unsaved", "replaced"].map((reason) => `rooms/a/map.wam.${reason}-${"0".repeat(64)}.bak`);
        const names = [key, ...copies, "rooms/a/old.png", "rooms/a/map.wam.bak"];
        const removed: string[] = [];
        // The new ZIP holds the room's map, and then not even that.
        for (const zip of [["map.tmj"], []]) {
            removed.length = 0;
            if (store === "disk") {
                for (const name of names) await disk.writeStringAsFile(name, blank);
                await disk.deleteFilesExceptWAM("rooms/a", zip, (name) => removed.push(name));
                for (const copy of copies) expect(await disk.readFileAsString(copy)).toBe(blank);
            } else {
                const send = vi.fn((command: unknown) =>
                    Promise.resolve(
                        command instanceof ListObjectsV2Command ? { Contents: names.map((Key) => ({ Key })) } : {}
                    )
                );
                const s3 = new S3FileSystem({ send } as unknown as S3, "bucket");
                await s3.deleteFilesExceptWAM("rooms/a", zip, (name) => removed.push(name));
            }
            const kept = zip.length ? [key] : [];
            expect(removed.sort()).toEqual(names.filter((name) => ![...copies, ...kept].includes(name)).sort());
        }
    });
    /* eslint-enable no-await-in-loop */

    it("moves everything from the root of an S3 store into a folder, once", async () => {
        const copied: [string, string][] = [];
        const send = vi.fn((command: unknown) => {
            if (command instanceof ListObjectsV2Command) {
                // The second page already shows what the first one copied.
                const first = !command.input.ContinuationToken;
                return Promise.resolve(
                    first
                        ? { Contents: [{ Key: "a/map.wam" }], IsTruncated: true, NextContinuationToken: "2" }
                        : { Contents: [{ Key: "moved/a/map.wam" }, { Key: "z.png" }] }
                );
            }
            if (command instanceof CopyObjectCommand) {
                copied.push([String(command.input.CopySource), String(command.input.Key)]);
            }
            return Promise.resolve({});
        });
        await new S3FileSystem({ send } as unknown as S3, "bucket").move("", "moved");
        expect(copied.map(([, to]) => to).sort()).toEqual(["moved/a/map.wam", "moved/z.png"]);
    });

    // The disk store drops a "/" at the end of an entry's name.
    it.each(["", "/", "//"])("never changes a recovery copy from a ZIP entry ending in '%s'", async (end) => {
        const [kept, missing] = ["unsaved", "replaced"].map(
            (reason) => `rooms/a/map.wam.${reason}-${"0".repeat(64)}.bak`
        );
        await disk.writeStringAsFile(kept, "the kept edit");
        const chunks: Buffer[] = [];
        const archive = archiver("zip");
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        const finished = once(archive, "end");
        archive.append("other bytes", { name: path.basename(kept) + end });
        archive.append("a copy from a download", { name: path.basename(missing) + end });
        await archive.finalize();
        await finished;
        const body = new FormData();
        body.append("directory", "rooms/a");
        body.append("file", new Blob([Buffer.concat(chunks)]), "rooms.zip");

        const upload = await fetch(url + "/upload", { method: "POST", body });

        expect(upload.status).toBe(200);
        expect(await disk.readFileAsString(kept)).toBe("the kept edit");
        expect(await disk.readFileAsString(missing)).toBe("a copy from a download");
    });

    it("names a restored copy by its content where the store cannot refuse a second write", async () => {
        const copy = `rooms/a/map.wam.unsaved-${"0".repeat(64)}.bak`;
        vi.spyOn(disk, "assertCanCreate").mockRejectedValue(new Error("does not honour If-None-Match"));
        const restore = async (content: string) => {
            const chunks: Buffer[] = [];
            const archive = archiver("zip");
            archive.on("data", (chunk: Buffer) => chunks.push(chunk));
            const finished = once(archive, "end");
            archive.append(content, { name: path.basename(copy) });
            await archive.finalize();
            await finished;
            const body = new FormData();
            body.append("directory", "rooms/a");
            body.append("file", new Blob([Buffer.concat(chunks)]), "rooms.zip");
            const upload = await fetch(url + "/upload", { method: "POST", body });
            expect(upload.status).toBe(200);
            return upload.text();
        };

        const renamed = `Restored under another name: ${path.basename(copy)} as map.wam.unsaved-`;
        expect(await restore("one edit")).toContain(renamed);
        expect(await restore("another edit")).toContain(renamed);
        expect(await restore("one edit")).toContain(renamed);

        const names = (await disk.listFiles("rooms/a")).filter((name) => name.endsWith(".bak"));
        expect(names).not.toContain(path.basename(copy));
        const held = await Promise.all(names.map((name) => disk.readFileAsString(`rooms/a/${name}`)));
        expect(held.sort()).toEqual(["another edit", "one edit"]);
    });

    it("counts a ZIP's rooms as being written until the list made from them is stored", async () => {
        let writing = 0;
        vi.spyOn(mapList, "whileWriting").mockImplementation((_domain, _path, write) => {
            writing++;
            const running = write();
            void running.then(() => writing--);
            return running;
        });
        let whileListing = -1;
        vi.spyOn(mapList, "generateCacheFile").mockImplementation(() => {
            whileListing = writing;
            return Promise.resolve();
        });
        const chunks: Buffer[] = [];
        const archive = archiver("zip");
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        const finished = once(archive, "end");
        archive.append(blank, { name: "map.wam" });
        await archive.finalize();
        await finished;
        const body = new FormData();
        body.append("directory", "rooms/a");
        body.append("file", new Blob([Buffer.concat(chunks)]), "rooms.zip");

        expect((await fetch(url + "/upload", { method: "POST", body })).status).toBe(200);

        expect(whileListing).toBe(1);
        expect(writing).toBe(0);
    });

    it("notes every room of a ZIP when map-storage stops before listing them", async () => {
        let list!: () => void;
        const listing = new Promise<void>((resolve) => {
            list = resolve;
        });
        let reached!: () => void;
        const inside = new Promise<void>((resolve) => {
            reached = resolve;
        });
        vi.spyOn(mapList, "generateCacheFile").mockImplementation(() => {
            reached();
            return listing;
        });
        const chunks: Buffer[] = [];
        const archive = archiver("zip");
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        const finished = once(archive, "end");
        archive.append(blank, { name: "one.wam" });
        archive.append(blank, { name: "two.wam" });
        await archive.finalize();
        await finished;
        const body = new FormData();
        body.append("directory", "rooms/a");
        body.append("file", new Blob([Buffer.concat(chunks)]), "rooms.zip");
        const upload = fetch(url + "/upload", { method: "POST", body });
        await inside;

        await mapList.drain();

        const noted = JSON.parse(await disk.readFileAsString("__cache.json")) as { unrepaired?: string[] };
        expect(noted.unrepaired?.sort()).toEqual(["rooms/a/one.wam", "rooms/a/two.wam"]);
        list();
        expect((await upload).status).toBe(200);
    });

    it("says which recovery copies a ZIP left unchanged, and only those", async () => {
        const [different, same, missing] = ["0", "1", "2"].map(
            (hash) => `rooms/a/<b>.wam.unsaved-${hash.repeat(64)}.bak`
        );
        await disk.writeStringAsFile(different, "the kept edit");
        await disk.writeStringAsFile(same, "the same edit");
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const upload = async (entries: [string, string][]) => {
            const chunks: Buffer[] = [];
            const archive = archiver("zip");
            archive.on("data", (chunk: Buffer) => chunks.push(chunk));
            const finished = once(archive, "end");
            for (const [name, content] of entries) archive.append(content, { name: path.basename(name) });
            await archive.finalize();
            await finished;
            const body = new FormData();
            body.append("directory", "rooms/a");
            body.append("file", new Blob([Buffer.concat(chunks)]), "rooms.zip");
            return fetch(url + "/upload", { method: "POST", body });
        };

        const quiet = await upload([
            [same, "the same edit"],
            [missing, "a copy from a download"],
        ]);
        expect(quiet.status).toBe(200);
        expect(await quiet.text()).toBe("File successfully uploaded.");
        expect(warn).not.toHaveBeenCalled();

        const skipped = await upload([
            [different, "other bytes"],
            [same, "the same edit"],
        ]);
        expect(skipped.status).toBe(200);
        expect(skipped.headers.get("content-type")).toMatch(/^text\/plain/);
        expect(await skipped.text()).toBe(
            `File successfully uploaded. Left unchanged, a different recovery copy already exists: ${path.basename(
                different
            )}`
        );
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][1]).toContain(path.basename(different));
        expect(warn.mock.calls[0][1]).not.toContain(path.basename(same));
        expect(await disk.readFileAsString(different)).toBe("the kept edit");
    });

    const copy = `rooms/a/map.wam.unsaved-${"0".repeat(64)}.bak`;
    const newCopy = `rooms/a/map.wam.replaced-${"0".repeat(64)}.bak`;
    // A PUT of a new file, and one that may replace a file, as JSON and as a form.
    function put(name: string, headers: Record<string, string> = {}, form = false) {
        const body = new FormData();
        body.append("file", new Blob(["other bytes"]), "file.bak");
        return fetch(`${url}/${name}`, {
            method: "PUT",
            headers: form ? headers : { "Content-Type": "application/json", ...headers },
            body: form ? body : JSON.stringify({ other: "bytes" }),
        });
    }
    function post(route: "move" | "copy", source: string, destination: string) {
        return fetch(`${url}/${route}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ source, destination }),
        });
    }

    describe("moving a folder into one that already holds some of its files", () => {
        const merge = (source: string, destination: string) =>
            fetch(url + "/move", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ source, destination, merge: true }),
            });
        const put = (file: string, content: string) => disk.writeStringAsFile(file, content);

        it("finishes a move that was cut off", async () => {
            await put("old/world/room/map.wam", blank);
            await put("old/world/assets/entities/entities.json", "{}");
            // Copied but not yet removed, and moved already.
            await put("new/world/assets/entities/entities.json", "{}");
            await put("new/world/assets/entities/chair.png", "chair");
            expect((await merge("old/world", "new/world")).status).toBe(200);
            expect(await disk.exist("old/world")).toBe(false);
            expect(await disk.readFileAsString("new/world/room/map.wam")).toBe(blank);
            expect(await disk.readFileAsString("new/world/assets/entities/entities.json")).toBe("{}");
            expect(await disk.readFileAsString("new/world/assets/entities/chair.png")).toBe("chair");
        });

        it("moves nothing when a file would land on a different one", async () => {
            await put("old/world/a.txt", "a");
            await put("old/world/b.txt", "new");
            await put("new/world/b.txt", "old");
            expect((await merge("old/world", "new/world")).status).toBe(409);
            expect(await disk.readFileAsString("old/world/a.txt")).toBe("a");
            expect(await disk.exist("new/world/a.txt")).toBe(false);
            expect(await disk.readFileAsString("new/world/b.txt")).toBe("old");
        });

        it("saves waiting edits before they move", async () => {
            await edit(key);
            await put("other/kept.txt", "kept");
            expect((await merge("rooms/a", "other")).status).toBe(200);
            expect(await disk.readFileAsString("other/map.wam")).toContain("unsaved");
            expect(await disk.readFileAsString("other/kept.txt")).toBe("kept");
        });

        it("refuses a folder inside itself", async () => {
            await put("old/a.txt", "a");
            expect((await merge("old", "old/inside")).status).toBe(400);
            expect(await disk.readFileAsString("old/a.txt")).toBe("a");
        });

        it.each([
            ["another size", { ContentLength: 2, ETag: "a" }, "a", false],
            ["the same mark", { ContentLength: 1, ETag: "a" }, "b", true],
            ["another mark and the same bytes", { ContentLength: 1, ETag: "b" }, "a", true],
            ["another mark and other bytes", { ContentLength: 1, ETag: "b" }, "b", false],
        ])("compares two bucket files with %s", async (_name, other, bytes, same) => {
            const send = vi.fn(({ input }: HeadObjectCommand) =>
                Promise.resolve(input.Key === "one" ? { ContentLength: 1, ETag: "a" } : other)
            );
            const getObject = vi.fn(({ Key }: { Key: string }) =>
                Promise.resolve({
                    Body: { transformToByteArray: () => Promise.resolve(Buffer.from(Key === "one" ? "a" : bytes)) },
                })
            );
            const bucket = new S3FileSystem({ send, getObject } as unknown as S3, "bucket");
            expect(await bucket.sameContent("one", "two")).toBe(same);
        });

        it("answers 404 when there is nothing to move", async () => {
            expect((await merge("old/world", "new/world")).status).toBe(404);
        });
    });

    // The disk store resolves all of these to the copy itself.
    it.each(["", "/", "/.", "//."])("refuses every write to a recovery copy, named with '%s' after it", async (end) => {
        await disk.writeStringAsFile(copy, "the kept edit");
        await disk.writeStringAsFile("rooms/a/other.txt", "other bytes");
        // fetch() resolves a last "." itself, so send it encoded in URLs; request bodies arrive as they are.
        const inUrl = copy + end;
        const writes = [
            () => put(inUrl),
            () => put(inUrl, {}, true),
            () => put(inUrl, { "If-None-Match": "*" }),
            () => fetch(`${url}/${inUrl}`, { method: "DELETE" }),
            () => post("move", "rooms/a/other.txt", copy + end),
            () => post("move", copy + end, "rooms/a/moved.txt"),
            () => post("copy", "rooms/a/other.txt", copy + end),
        ];

        for (const write of writes) {
            // eslint-disable-next-line no-await-in-loop
            expect((await write()).status).toBe(403);
        }

        expect(await disk.readFileAsString(copy)).toBe("the kept edit");
        expect(await disk.readFileAsString("rooms/a/other.txt")).toBe("other bytes");
        expect(await disk.exist("rooms/a/moved.txt")).toBe(false);
    });

    /* eslint-disable no-await-in-loop -- each case reuses the same files */
    it("refuses to create a file under a recovery copy's name", async () => {
        await disk.writeStringAsFile("rooms/a/other.txt", "other bytes");
        for (const name of [copy, newCopy, newCopy.toUpperCase()]) {
            await disk.deleteFiles(name);
            for (const write of [
                () => put(name),
                () => put(name, { "If-None-Match": "*" }, true),
                () => post("move", "rooms/a/other.txt", name),
                () => post("copy", "rooms/a/other.txt", name),
            ]) {
                expect((await write()).status).toBe(403);
            }
            expect(await disk.exist(name)).toBe(false);
        }
    });
    /* eslint-enable no-await-in-loop */

    it("still copies out of a recovery copy, writes other .bak files and moves a folder with copies", async () => {
        await disk.writeStringAsFile(copy, "the kept edit");

        expect((await post("copy", copy, "rooms/a/recovered.wam")).status).toBe(201);
        expect((await put("rooms/a/map.wam.bak")).status).toBe(200);
        expect((await post("move", "rooms/a", "rooms/b")).status).toBe(200);

        expect(await disk.readFileAsString("rooms/b/recovered.wam")).toBe("the kept edit");
        expect(await disk.readFileAsString(copy.replace("rooms/a", "rooms/b"))).toBe("the kept edit");
    });

    async function edit(name: string) {
        await disk.writeStringAsFile(name, blank);
        const map = await mapsManager.getOrLoadGameMap(name);
        map.updateLastCommandIdProperty("unsaved");
    }

    it.each(["succeeds", "fails and cannot put the room back"])(
        "keeps what a room held only while it may be needed, when the upload %s",
        async (outcome) => {
            const fails = outcome !== "succeeds";
            await disk.writeStringAsFile(key, blank);
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            const copies = async () => (await disk.listFiles("rooms/a")).filter(isRecoveryCopy);
            let during: string[] = [];
            const write = disk.writeStringAsFile.bind(disk);
            const writing = vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(async (file, content) => {
                during = await copies();
                await write(file, content);
            });
            if (fails) {
                writing.mockRejectedValueOnce(new Error("store away"));
                vi.spyOn(disk, "deleteFilesExceptWAM").mockRejectedValueOnce(new Error("store away"));
            }
            const chunks: Buffer[] = [];
            const archive = archiver("zip");
            archive.on("data", (chunk: Buffer) => chunks.push(chunk));
            archive.append(blank.replace("map.tmj", "other.tmj"), { name: "map.wam" });
            await archive.finalize();
            const body = new FormData();
            body.append("directory", "/rooms/a");
            body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");

            const response = await fetch(url + "/upload", { method: "POST", body });

            expect(response.status).toBe(fails ? 500 : 200);
            expect(during).toHaveLength(1);
            const left = await copies();
            expect(left).toHaveLength(fails ? 1 : 0);
            if (fails) expect(await disk.readFileAsString("rooms/a/" + left[0])).toBe(blank);
        }
    );

    it("removes and replaces nothing when a ZIP cannot keep a room's unsaved edits", async () => {
        await edit(key);
        await disk.writeStringAsFile("rooms/a/old.png", "asset");
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockRejectedValue(new Error("no space"));
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(blank.replace("map.tmj", "other.tmj"), { name: "map.wam" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");

        expect((await fetch(url + "/upload", { method: "POST", body })).status).toBe(500);

        expect(await disk.readFileAsString("rooms/a/old.png")).toBe("asset");
        expect(await disk.readFileAsString(key)).toBe(blank);
        expect(mapsManager.getUnsavedWam(key)?.lastCommandId).toBe("unsaved");
    });

    it("keeps unsaved edits beside a room file that an ordinary PUT replaces", async () => {
        await edit(key);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockImplementation(disk.writeStringAsFileIfAbsent.bind(disk));

        const put = await fetch(url + "/" + key, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: blank,
        });

        expect(put.status).toBe(200);
        const copy = (await disk.listFiles("rooms/a")).find((name) => name.startsWith("map.wam.unsaved-"));
        expect(await disk.readFileAsString("rooms/a/" + copy)).toContain("unsaved");
    });

    it.each(["copy", "move"])(
        "lets a %s take a room's name that only its recovery copies start with",
        async (route) => {
            const kept = `rooms/a/map.wam.unsaved-${"0".repeat(64)}.bak`;
            await disk.writeStringAsFile(kept, blank);
            await disk.writeStringAsFile("rooms/b/map.wam", blank);
            // A bucket counts every object whose name starts like this one.
            vi.spyOn(disk, "exist").mockImplementation(async (at) =>
                (await disk.listFiles("rooms")).some((name) => ("rooms/" + name).startsWith(at))
            );
            vi.spyOn(mapList, "generateCacheFile").mockResolvedValue(undefined);
            const request = (source: string, destination: string) =>
                fetch(`${url}/${route}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ source, destination }),
                });

            const source = route === "copy" ? kept : "rooms/b/map.wam";
            expect((await request(source, key)).ok).toBe(true);
            expect(await disk.readFileAsString(key)).toBe(blank);
            // And a file that is there is still never written over.
            await disk.writeStringAsFile("rooms/c/map.wam", "another");
            expect((await request("rooms/c/map.wam", key)).status).toBe(409);
            expect(await disk.readFileAsString(key)).toBe(blank);
        }
    );

    it.each([
        ["rooms/a", "rooms/b", ["rooms/b/map.wam", "rooms/b/map.wam.bak"]],
        ["rooms/a/", "rooms/b", ["rooms/b/map.wam", "rooms/b/map.wam.bak"]],
        ["rooms/a/map.wam", "rooms/b/map.wam", ["rooms/b/map.wam"]],
    ])("copies %s on an S3 store without what merely starts like it", async (source, destination, targets) => {
        const keys = ["rooms/a/map.wam", "rooms/a/map.wam.bak", "rooms/a2/map.wam", "rooms/a.png"];
        const copied: string[] = [];
        const send = vi.fn((command: unknown) => {
            if (command instanceof ListObjectsV2Command) {
                const prefix = command.input.Prefix ?? "";
                const found = keys.filter((name) => name.startsWith(prefix));
                return Promise.resolve({ Contents: found.map((Key) => ({ Key })) });
            }
            if (command instanceof CopyObjectCommand) copied.push(command.input.Key ?? "");
            return Promise.resolve({});
        });

        await new S3FileSystem({ send } as unknown as S3, "bucket").copy(source, destination);

        expect(copied.sort()).toEqual(targets);
    });

    it.each(["absent", "present", "unknown"])(
        "rechecks an ambiguous DELETE before conditional PUT (%s)",
        async (state) => {
            await edit(key);
            if (state === "absent") await disk.deleteFiles(key);
            vi.mocked(fileSystem.isFile).mockRejectedValueOnce(new Error("unavailable"));
            await expect(mapsManager.recheckRemoval(key)).rejects.toThrow("unavailable");
            if (state === "unknown") vi.mocked(fileSystem.isFile).mockRejectedValueOnce(new Error("still unavailable"));
            const put = await fetch(url + "/" + key, {
                method: "PUT",
                headers: { "Content-Type": "application/json", "If-None-Match": "*" },
                body: blank,
            });
            expect(put.status).toBe(state === "absent" ? 200 : state === "present" ? 412 : 500);
            expect(fileSystem.isFile).toHaveBeenCalledTimes(2);
            expect(Boolean(mapsManager.getGameMap(key))).toBe(state !== "absent");
            await mapsManager.flushLoadedMaps();
            expect((await disk.readFileAsString(key)).includes("unsaved")).toBe(state !== "absent");
        }
    );

    it.each(["immediate", "deferred", "on save", "retry", "unrelated"])(
        "verifies a PATCH whose S3 reply was lost (%s)",
        async (scenario) => {
            // The HTTP handler and the editor use the same versioned store.
            const store: FileSystemInterface = disk;
            let stored = blank;
            let etag = "original";
            let loseConfirmation = false;
            const writes: (string | undefined)[] = [];
            // Only the room's file is this mock's: a map switch also marks the list first.
            vi.spyOn(mapList, "noteUnrepaired").mockResolvedValue(undefined);
            vi.spyOn(store, "readFileAsString").mockImplementation((_name, version) => {
                if (loseConfirmation) {
                    loseConfirmation = false;
                    return Promise.reject(new Error("confirmation unavailable"));
                }
                if (version) version.etag = etag;
                return Promise.resolve(stored);
            });
            vi.spyOn(store, "writeStringAsFile").mockImplementation((_name, bytes, version) => {
                writes.push(version?.etag);
                if (!version || version.etag !== etag) return Promise.reject(new Error("stale ETag"));
                stored = bytes;
                if (writes.length === 1) {
                    if (scenario === "unrelated") stored = bytes + " ";
                    etag = "committed";
                    loseConfirmation = ["deferred", "on save", "retry"].includes(scenario);
                    return Promise.reject(new Error("lost response"));
                }
                etag = "saved";
                version.etag = etag;
                return Promise.resolve();
            });
            vi.mocked(fileSystem.readFileAsString).mockImplementation(store.readFileAsString.bind(store));
            vi.mocked(fileSystem.writeStringAsFile).mockImplementation(store.writeStringAsFile.bind(store));
            const old = await mapsManager.getOrLoadGameMap(key);
            old.updateLastCommandIdProperty("unsaved");
            const patch = () =>
                fetch(url + "/" + key, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./next.tmj" }]),
                });
            expect((await patch()).status).toBe(scenario === "immediate" ? 200 : 500);
            expect(writes).toEqual(["original"]);
            if (scenario === "unrelated") {
                expect((await patch()).status).toBe(500);
                expect(writes).toEqual(["original"]);
                expect(mapsManager.getGameMap(key)).toBe(old);
                expect(updateWAMFileInCache).not.toHaveBeenCalled();
                return;
            }
            if (scenario === "retry") {
                expect((await patch()).status).toBe(200);
                expect(writes).toEqual(["original", "committed"]);
                expect(JSON.parse(stored)).toMatchObject({ lastCommandId: "unsaved", mapUrl: "./next.tmj" });
                return;
            }
            if (scenario === "on save") {
                await mapsManager.saveMapNow(key);
                expect(writes).toEqual(["original"]);
                expect(mapsManager.getGameMap(key)).toBeUndefined();
            }
            const next = await mapsManager.getOrLoadGameMap(key);
            expect(next.getWam()).toMatchObject({ lastCommandId: "unsaved", mapUrl: "./next.tmj" });
            expect(updateWAMFileInCache).toHaveBeenCalledOnce();
            next.updateLastCommandIdProperty("later");
            await mapsManager.saveMapNow(key);
            expect(writes).toEqual(["original", "committed"]);
            expect(JSON.parse(stored)).toMatchObject({ lastCommandId: "later", mapUrl: "./next.tmj" });
        }
    );

    it("puts back a room with what was changed in it and not saved, when a ZIP cannot finish", async () => {
        await disk.writeStringAsFile(key, blank);
        const old = await mapsManager.getOrLoadGameMap(key);
        old.updateLastCommandIdProperty("unsaved");
        vi.spyOn(disk, "deleteFilesExceptWAM").mockRejectedValueOnce(new Error("store away"));
        vi.spyOn(console, "error").mockImplementation(() => undefined);

        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(JSON.stringify({ ...JSON.parse(blank), mapUrl: "./new.tmj" }), { name: "map.wam" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        const response = await fetch(url + "/upload", { method: "POST", body });

        expect(response.status).toBe(500);
        expect(JSON.parse(await disk.readFileAsString(key))).toMatchObject({
            ...JSON.parse(blank),
            lastCommandId: "unsaved",
        });
    });

    it.each(["PUT", "ZIP"])("reconciles an ambiguous %s replacement before another edit", async (method) => {
        await disk.writeStringAsFile(key, blank);
        const old = await mapsManager.getOrLoadGameMap(key);
        old.updateLastCommandIdProperty("unsaved");
        const replacement = JSON.stringify({
            ...JSON.parse(blank),
            areas: [
                {
                    id: "replacement",
                    name: "new",
                    x: 0,
                    y: 0,
                    width: 32,
                    height: 32,
                    visible: true,
                    properties: [],
                },
            ],
        });
        let stored = blank;
        let loseConfirmation = true;
        let written = false;
        vi.spyOn(disk, "writeStringAsFile").mockImplementation((name, bytes) => {
            // The map list is written too, after a failed ZIP. A ZIP's put-back of the room does not get through.
            if (name === key && !written) {
                stored = bytes;
                written = true;
            }
            return Promise.reject(new Error("lost replacement response"));
        });
        vi.spyOn(disk, "readFileAsString").mockImplementation(() => {
            // The read that would confirm the write fails; one made before it, as a ZIP does, answers.
            if (loseConfirmation && written) {
                loseConfirmation = false;
                return Promise.reject(new Error("confirmation unavailable"));
            }
            return Promise.resolve(stored);
        });
        vi.mocked(fileSystem.readFileAsString).mockImplementation((name) =>
            // A kept copy reads back as itself: it is looked at again before the room's file is replaced.
            isRecoveryCopy(name) ? DiskFileSystem.prototype.readFileAsString.call(disk, name) : Promise.resolve(stored)
        );

        let response: Response;
        if (method === "PUT") {
            response = await fetch(url + "/" + key, {
                method,
                headers: { "Content-Type": "application/json" },
                body: replacement,
            });
        } else {
            const archive = archiver("zip");
            const chunks: Buffer[] = [];
            archive.on("data", (chunk: Buffer) => chunks.push(chunk));
            archive.append(replacement, { name: "map.wam" });
            await archive.finalize();
            const body = new FormData();
            body.append("directory", "/rooms/a");
            body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
            response = await fetch(url + "/upload", { method: "POST", body });
        }

        expect(response.status).toBe(500);
        expect(mapsManager.getGameMap(key)).toBe(old);
        const next = await mapsManager.getOrLoadGameMap(key);
        expect(next).not.toBe(old);
        expect(next.getWam()?.areas?.[0]).toMatchObject({ id: "replacement" });
    });

    it("keeps unsaved edits and announces the replaced room when another entry of the ZIP fails", async () => {
        await edit(key);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockImplementation(disk.writeStringAsFileIfAbsent.bind(disk));
        // A file the folder already has is written after the room is.
        await disk.writeStringAsFile("rooms/a/tileset1.png", "old tiles");
        vi.spyOn(disk, "writeFile").mockRejectedValueOnce(new Error("disk full"));
        const list = vi.spyOn(mapList, "generateCacheFile");
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(blank, { name: "map.wam" });
        archive.append("tiles", { name: "tileset1.png" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");

        const upload = await fetch(url + "/upload", { method: "POST", body });

        expect(upload.status).toBe(500);
        expect(list).toHaveBeenCalled();
        expect(refresh).toHaveBeenCalledWith(expect.stringContaining("/rooms/a/map.wam"));
        const copy = (await disk.listFiles("rooms/a")).find((name) => name.startsWith("map.wam.unsaved-"));
        expect(await disk.readFileAsString("rooms/a/" + copy)).toContain("unsaved");
    });

    it("keeps what a replaced room held when a later entry of the ZIP fails", async () => {
        const saved = blank.replace("map.tmj", "saved.tmj");
        await disk.writeStringAsFile(key, saved);
        await disk.writeStringAsFile("rooms/a/tileset1.png", "old tiles");
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const upload = async (entries: [string, string][]) => {
            const chunks: Buffer[] = [];
            const archive = archiver("zip");
            archive.on("data", (chunk: Buffer) => chunks.push(chunk));
            for (const [name, content] of entries) archive.append(content, { name });
            await archive.finalize();
            const body = new FormData();
            body.append("directory", "/rooms/a");
            body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
            const response = await fetch(url + "/upload", { method: "POST", body });
            answer = await response.text();
            return response.status;
        };
        let answer = "";
        const copies = async () => (await disk.listFiles("rooms/a")).filter(isRecoveryCopy);
        vi.spyOn(disk, "writeFile").mockRejectedValueOnce(new Error("disk full"));

        expect(
            await upload([
                ["map.wam", blank],
                ["tileset1.png", "tiles"],
            ])
        ).toBe(500);

        const [kept, ...others] = await copies();
        expect(others).toEqual([]);
        expect(await disk.readFileAsString("rooms/a/" + kept)).toBe(saved);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("kept beside them"), JSON.stringify([key]));
        const address = `${url}/download?directory=%2Frooms%2Fa`;
        expect(answer).toBe(
            "Upload stopped. We couldn't save tileset1.png. We already replaced map.wam. Download the map to get its " +
                "backup (.bak). Check for newer edits before retrying the same ZIP.\n\n" +
                `Backup of map.wam: ${kept}, in ${address}`
        );
        expect(Buffer.from(await (await fetch(address)).arrayBuffer()).includes(kept)).toBe(true);

        // A second try finishes the job, and the first backup stays through it.
        expect(
            await upload([
                ["map.wam", blank],
                ["tileset1.png", "tiles"],
            ])
        ).toBe(200);
        expect(await copies()).toEqual([kept]);
        expect(await disk.readFileAsString("rooms/a/" + kept)).toBe(saved);

        // The same room content again, replaced by a ZIP that brings that copy back: it stays.
        await disk.writeStringAsFile(key, saved);
        await disk.deleteFiles("rooms/a/" + kept);
        expect(
            await upload([
                ["map.wam", blank],
                [kept, saved],
            ])
        ).toBe(200);
        expect(await copies()).toEqual([kept]);
    });

    it.each(["cannot be read back", "is gone"])(
        "keeps the earlier room when a write refused on a second send %s",
        async (after) => {
            const saved = blank.replace("map.tmj", "saved.tmj");
            await disk.writeStringAsFile(key, saved);
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            const read = disk.readFileAsString.bind(disk);
            let refused = false;
            vi.spyOn(disk, "readFileAsString").mockImplementation((file, ...rest) => {
                if (!refused || file !== key) return read(file, ...rest);
                return Promise.reject(after === "is gone" ? new FileNotFoundError("gone") : new Error("unreachable"));
            });
            const write = disk.writeStringAsFile.bind(disk);
            vi.spyOn(disk, "writeStringAsFile").mockImplementationOnce(async (file, content) => {
                await write(file, content);
                refused = true;
                // The client sent it again after the reply was lost, and the store refused the second send.
                throw Object.assign(new Error("refused"), { $metadata: { httpStatusCode: 412, attempts: 2 } });
            });
            const chunks: Buffer[] = [];
            const archive = archiver("zip");
            archive.on("data", (chunk: Buffer) => chunks.push(chunk));
            archive.append(blank, { name: "map.wam" });
            await archive.finalize();
            const body = new FormData();
            body.append("directory", "/rooms/a");
            body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");

            expect((await fetch(url + "/upload", { method: "POST", body })).status).toBe(500);

            const [kept, ...others] = (await disk.listFiles("rooms/a")).filter(isRecoveryCopy);
            expect(others).toEqual([]);
            expect(await read("rooms/a/" + kept)).toBe(saved);
        }
    );

    async function stoppedUpload(entries: [string, string][], base = url, headers: Record<string, string> = {}) {
        const chunks: Buffer[] = [];
        const archive = archiver("zip");
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        for (const [name, content] of entries) archive.append(content, { name });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/b");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        const response = await fetch(base + "/upload", { method: "POST", body, headers });
        expect(response.status).toBe(500);
        expect(response.headers.get("content-type")).toContain("text/plain");
        return response.text();
    }

    it("gives the backup's address under the host a proxy forwarded", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await disk.writeStringAsFile("rooms/b/map.wam", blank);
        await disk.writeStringAsFile("rooms/b/tileset1.png", "old tiles");
        vi.spyOn(disk, "writeFile").mockRejectedValueOnce(new Error("disk full"));

        const answer = await stoppedUpload(
            [
                ["map.wam", blank],
                ["tileset1.png", "tiles"],
            ],
            url,
            { "x-forwarded-host": "maps.example.test:8443, inner.local" }
        );

        expect(answer).toContain("in http://maps.example.test:8443/download?directory=%2Frooms%2Fb");
    });

    it.each([
        ["", ""],
        ["rooms", "rooms/"],
    ])('zips the S3 keys under "%s" for a download', async (folder, prefix) => {
        const keys = ["map.wam", "rooms/a/tile.png"];
        const send = vi.fn((command: ListObjectsV2Command | GetObjectCommand) =>
            Promise.resolve(
                command instanceof ListObjectsV2Command
                    ? {
                          Contents: keys
                              .filter((Key) => Key.startsWith(command.input.Prefix ?? ""))
                              .map((Key) => ({ Key })),
                      }
                    : { Body: Readable.from("bytes") }
            )
        );
        const append = vi.fn();

        await new S3FileSystem({ send } as unknown as S3, "bucket").archiveDirectory(
            { append } as unknown as Archiver,
            folder
        );

        expect(append.mock.calls.map(([, entry]) => (entry as { name: string }).name)).toEqual(
            keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
        );
    });

    it("says no files changed when a ZIP stops before anything did", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        await disk.writeStringAsFile("rooms/b/tileset1.png", "old tiles");
        vi.spyOn(disk, "writeFile").mockRejectedValueOnce(new Error("disk full"));

        expect(await stoppedUpload([["tileset1.png", "tiles"]])).toBe(
            "Upload stopped. We couldn't save tileset1.png. No files changed. Try uploading the same ZIP again."
        );
    });

    it("names what was added and removed when a ZIP stops without replacing a room", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        await disk.writeStringAsFile("rooms/b/tileset1.png", "old tiles");
        await disk.writeStringAsFile("rooms/b/old.png", "left out of the ZIP");
        const write = disk.writeFile.bind(disk);
        vi.spyOn(disk, "writeFile").mockImplementation((entry, file) =>
            file.endsWith("tileset1.png") ? Promise.reject(new Error("disk full")) : write(entry, file)
        );

        expect(
            await stoppedUpload([
                ["tileset1.png", "tiles"],
                ["new.png", "more"],
            ])
        ).toBe(
            "Upload stopped. We couldn't save tileset1.png. No room file was replaced, but other files changed. " +
                "Some rooms may look different. Review changed files before retrying.\n\n" +
                "Files changed:\n- new.png\n\nFiles removed:\n- old.png"
        );
    });

    it("does not claim to know what a failed write did on a store that is not a disk", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        // Stands for S3: a write whose reply is lost may have landed.
        const store = new Proxy(disk, { getPrototypeOf: () => Object.prototype });
        const app = express();
        new UploadController(app, store, mapList);
        const other = app.listen(0, "127.0.0.1");
        await once(other, "listening");
        const address = other.address();
        if (!address || typeof address === "string") throw new Error("Missing server address");
        await disk.writeStringAsFile("rooms/b/tileset1.png", "old tiles");
        vi.spyOn(disk, "writeFile").mockRejectedValueOnce(new Error("reply lost"));
        try {
            expect(await stoppedUpload([["tileset1.png", "tiles"]], `http://127.0.0.1:${address.port}`)).toBe(
                "Upload stopped. We couldn't save tileset1.png. We couldn't confirm which files changed. " +
                    "Check the map before retrying."
            );
        } finally {
            other.close();
            other.closeAllConnections();
        }
    });

    it("gives each replacement its own copy, so one giving up takes nothing from the other", async () => {
        const first = await mapsManager.keepWhileReplacing(key, "what both replace");
        await mapsManager.keepWhileReplacing(key, "what both replace");

        await first.drop();

        const [kept, ...others] = (await disk.listFiles("rooms/a")).filter(isRecoveryCopy);
        expect(others).toEqual([]);
        expect(await disk.readFileAsString("rooms/a/" + kept)).toBe("what both replace");
    });

    it("deletes a single file that is not a room's", async () => {
        await disk.writeStringAsFile("rooms/a/picture.png", "bytes");
        const response = await fetch(url + "/rooms/a/picture.png", { method: "DELETE" });
        expect(response.status).toBe(204);
        expect(await disk.exist("rooms/a/picture.png")).toBe(false);
    });

    it.each(["rooms/a/map.wam", "rooms/a/"])(
        "checks the map list when the reply to deleting %s is lost",
        async (at) => {
            await disk.writeStringAsFile(key, blank);
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            const queue = vi.spyOn(mapList, "queueRemovalRepairs");
            const remove = disk.deleteFiles.bind(disk);
            vi.spyOn(disk, "deleteFiles").mockImplementationOnce(async (file) => {
                await remove(file);
                throw new Error("reply lost");
            });

            const response = await fetch(url + "/" + at, { method: "DELETE" });

            expect(response.status).toBe(500);
            expect(queue).toHaveBeenCalledWith(expect.any(String), [key]);
        }
    );

    it("evicts nested maps and keeps new loads waiting until the directory has been deleted", async () => {
        await edit(key);
        await edit(sibling);
        const late = "rooms/a/nested/edit.wam";
        const remove = disk.deleteFiles.bind(disk);
        let after!: Promise<void>;
        let existedDuringLoad: boolean | undefined;
        vi.spyOn(disk, "deleteFiles").mockImplementationOnce(async (folder, removed) => {
            after = editionLocks.waitForLock(late, async () => {
                existedDuringLoad = await disk.exist(late);
            });
            await remove(folder, removed);
        });
        await edit(late);
        expect((await fetch(url + "/rooms//a", { method: "DELETE" })).status).toBe(204);
        await after;
        expect(existedDuringLoad).toBe(false);
        expect(mapsManager.getLoadedMaps()).toEqual([sibling]);
        await mapsManager.flushLoadedMaps();
        expect(await disk.exist("rooms/a")).toBe(false);
        expect(await disk.readFileAsString(sibling)).toContain("unsaved");
    });

    it("checks the listed rooms if the folder could not be listed and the DELETE reply is lost", async () => {
        await disk.writeStringAsFile(key, blank);
        expect((await fetch(url + "/maps")).status).toBe(200);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const queue = vi.spyOn(mapList, "queueRemovalRepairs");
        vi.spyOn(disk, "listFiles").mockRejectedValueOnce(new Error("listing unavailable"));
        const remove = disk.deleteFiles.bind(disk);
        vi.spyOn(disk, "deleteFiles").mockImplementationOnce(async (folder) => {
            await remove(folder);
            throw new Error("reply lost");
        });

        expect((await fetch(url + "/rooms/a", { method: "DELETE" })).status).toBe(500);

        expect(queue).toHaveBeenCalledWith(expect.any(String), [key]);
        const listed = await fetch(url + "/maps");
        expect(Object.keys(MapsCacheFileFormat.parse(await listed.json()).maps)).toEqual([]);
    });

    it("repairs only confirmed WAM removals after a partial S3 batch failure", async () => {
        const retained = "rooms/a/retained.wam";
        await edit(retained);
        await disk.writeStringAsFile(key, blank);
        const list = async () => {
            const response = await fetch(url + "/maps");
            expect(response.status).toBe(200);
            return Object.keys(MapsCacheFileFormat.parse(await response.json()).maps).sort();
        };
        expect(await list()).toEqual([key, retained]);

        const remove = disk.deleteFiles.bind(disk);
        const send = async (command: unknown) => {
            if (command instanceof ListObjectsV2Command) return { Contents: [{ Key: key }, { Key: retained }] };
            if (command instanceof DeleteObjectsCommand) {
                await remove(key);
                return { Deleted: [{ Key: key }], Errors: [{ Key: retained, Code: "AccessDenied" }] };
            }
            throw new Error("Unexpected S3 command");
        };
        const s3 = new S3FileSystem({ send } as unknown as S3, "bucket");
        vi.spyOn(disk, "deleteFiles").mockImplementationOnce(s3.deleteFiles.bind(s3));
        const queueRemovalRepairs = vi.spyOn(mapList, "queueRemovalRepairs");
        expect(
            (
                await fetch(url + "/rooms/a/", {
                    method: "DELETE",
                    headers: { "X-Forwarded-Host": "maps.example.test" },
                })
            ).status
        ).toBe(500);
        expect(queueRemovalRepairs).toHaveBeenCalledWith("maps.example.test", [key]);
        expect(mapsManager.getLoadedMaps()).toEqual([retained]);
        vi.spyOn(disk, "writeStringAsFile").mockRejectedValueOnce(new Error("list offline"));
        const read = vi.spyOn(disk, "readFileAsString");
        expect(await list()).toEqual([key, retained]);
        expect(await list()).toEqual([retained]);
        expect(read.mock.calls.map(([path]) => path)).not.toContain(retained);
    });

    it.each([
        { target: "rooms/a", stage: "immediate" },
        { target: "rooms/a", stage: "empty retry" },
        { target: "rooms/a", stage: "shutdown" },
        { target: key, stage: "immediate" },
        { target: key, stage: "shutdown" },
    ])("checks for a lost DELETE reply at $target ($stage)", async ({ target, stage }) => {
        await edit(key);
        const remove = disk.deleteFiles.bind(disk);
        vi.spyOn(disk, "deleteFiles").mockImplementationOnce(async (requestedPath) => {
            await remove(requestedPath);
            throw new Error("lost response");
        });
        if (stage !== "immediate") vi.mocked(fileSystem.isFile).mockRejectedValueOnce(new Error("unavailable"));
        const request = () => fetch(url + "/" + target, { method: "DELETE" });
        expect((await request()).status).toBe(500);
        expect(Boolean(mapsManager.getGameMap(key))).toBe(stage !== "immediate");
        if (stage === "empty retry") {
            expect((await request()).status).toBe(204);
            expect(mapsManager.getGameMap(key)).toBeUndefined();
        }
        await mapsManager.flushLoadedMaps();
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect(await disk.exist(key)).toBe(false);
    });

    it.each(["rooms/a", key])(
        "keeps the pending edit if DELETE %s failed and its presence check was inconclusive",
        async (target) => {
            await edit(key);
            vi.spyOn(disk, "deleteFiles").mockRejectedValueOnce(new Error("delete failed"));
            vi.mocked(fileSystem.isFile).mockRejectedValueOnce(new Error("unavailable"));
            expect((await fetch(url + "/" + target, { method: "DELETE" })).status).toBe(500);
            expect(fileSystem.isFile).toHaveBeenCalledWith(key, expect.any(Function));
            expect(mapsManager.getGameMap(key)).toBeDefined();
            await mapsManager.flushLoadedMaps();
            expect(await disk.readFileAsString(key)).toContain("unsaved");
        }
    );

    it("does not evict a newer editor instance on a late absence result", async () => {
        await edit(key);
        vi.mocked(fileSystem.isFile).mockImplementationOnce(async () => {
            mapsManager.clearAfterUpload(key);
            await edit(key);
            return false;
        });
        await mapsManager.recheckRemoval(key);
        expect(mapsManager.getGameMap(key)).toBeDefined();
        await mapsManager.flushLoadedMaps();
        expect(await disk.readFileAsString(key)).toContain("unsaved");
    });

    it.each(["rooms/a", key])(
        "moves the latest edits from %s without touching a similarly named sibling",
        async (source) => {
            await edit(key);
            await edit(sibling);
            const response = await fetch(url + "/move", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ source, destination: source.replace("rooms/a", "other") }),
            });
            expect(response.status).toBe(200);
            expect(mapsManager.getLoadedMaps()).toEqual([sibling]);
            await mapsManager.flushLoadedMaps();
            expect(await disk.exist(key)).toBe(false);
            expect(await disk.readFileAsString("other/map.wam")).toContain("unsaved");
            expect(await disk.readFileAsString(sibling)).toContain("unsaved");
        }
    );

    it("answers 404, not success, for a move that would move nothing", async () => {
        await disk.writeStringAsFile(key, blank);
        const response = await fetch(url + "/move", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ source: "rooms/my room/map.wam", destination: "other/map.wam" }),
        });
        expect(response.status).toBe(404);
        expect(await disk.exist(key)).toBe(true);
    });

    it.each(["removed", "changed"])(
        "switches the map with an unsaved setting %s beside an old Jitsi setting",
        async (change) => {
            const setting = (id: string) => ({ id, type: "openWebsite", link: "https://example.test/" + id });
            const jitsi = { id: "j", type: "jitsiRoomProperty", roomName: "old", jitsiRoomConfig: {} };
            const area = { id: "area", name: "area", x: 0, y: 0, width: 32, height: 32, visible: true };
            await disk.writeStringAsFile(
                key,
                JSON.stringify({
                    ...(JSON.parse(blank) as object),
                    areas: [{ ...area, custom: "kept", properties: [jitsi, setting("s1"), setting("s2")] }],
                })
            );
            const map = await mapsManager.getOrLoadGameMap(key);
            const properties = map.getWam()?.areas[0].properties;
            if (!properties) throw new Error("Missing properties");
            if (change === "removed") properties.splice(1, 1);
            else if (properties[1].type === "openWebsite") properties[1].link = "https://example.test/new";
            const response = await fetch(url + "/" + key, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./next.tmj" }]),
            });
            expect(response.status).toBe(200);
            const stored = JSON.parse(await disk.readFileAsString(key)) as {
                mapUrl: string;
                areas: { custom: string; properties: { id: string; link?: string }[] }[];
            };
            expect(stored.mapUrl).toBe("./next.tmj");
            expect(stored.areas[0].custom).toBe("kept");
            expect(stored.areas[0].properties.map(({ id, link }) => [id, link])).toEqual(
                change === "removed"
                    ? [
                          ["j", undefined],
                          ["s1", "https://example.test/s1"],
                      ]
                    : [
                          ["j", undefined],
                          ["s1", "https://example.test/s1"],
                          ["s2", "https://example.test/new"],
                      ]
            );
        }
    );

    it("keeps a dirty WAM paired with a ZIP's TMJ and evicts only omitted WAMs", async () => {
        await edit(key);
        const omitted = "rooms/a/deleted.wam";
        await edit(omitted);
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        const map = await readFile(
            path.join(__dirname, "../../../tests/assets/maps/tests/entity_open_tab_interaction.tmj"),
            "utf8"
        );
        archive.append(map.replace("../../assets/tileset1.png", "tileset1.png"), { name: "map.tmj" });
        archive.append("tiles", { name: "tileset1.png" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        const upload = await fetch(url + "/upload", { method: "POST", body });
        expect(upload.status).toBe(200);
        expect(mapsManager.getLoadedMaps()).toEqual([key]);
        await mapsManager.flushLoadedMaps();
        expect(await disk.exist(omitted)).toBe(false);
        expect(await disk.readFileAsString(key)).toContain("unsaved");
    });

    it("deletes nothing when a ZIP needs a new room file and the store cannot create one safely", async () => {
        await disk.writeStringAsFile("rooms/a/old.png", "kept");
        vi.spyOn(disk, "assertCanCreate").mockRejectedValueOnce(new Error("cannot create"));
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        const map = await readFile(
            path.join(__dirname, "../../../tests/assets/maps/tests/entity_open_tab_interaction.tmj"),
            "utf8"
        );
        archive.append(map.replace("../../assets/tileset1.png", "tileset1.png"), { name: "new.tmj" });
        archive.append("tiles", { name: "tileset1.png" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");

        const upload = await fetch(url + "/upload", { method: "POST", body });

        expect(upload.status).toBe(500);
        expect(await disk.readFileAsString("rooms/a/old.png")).toBe("kept");
        expect(await disk.exist("rooms/a/new.tmj")).toBe(false);
    });

    it("does not bring back a room that another map-storage removes while a ZIP replaces it", async () => {
        const objects = new Map([[key, blank]]);
        const refusal = (name: string, httpStatusCode: number) =>
            Promise.reject(new S3ServiceException({ name, $fault: "client", $metadata: { httpStatusCode } }));
        const send = (command: unknown) => {
            if (command instanceof ListObjectsV2Command) {
                const found = [...objects.keys()].filter((name) => name.startsWith(command.input.Prefix ?? ""));
                return Promise.resolve({ Contents: found.map((Key) => ({ Key })) });
            }
            if (command instanceof PutObjectCommand) {
                const { Key = "", Body, IfMatch, IfNoneMatch } = command.input;
                // The other map-storage's removal lands just before this write does.
                if (Key === key) objects.delete(key);
                if (IfMatch && !objects.has(Key)) return refusal("NoSuchKey", 404);
                if (objects.has(Key) && (IfNoneMatch || (IfMatch && IfMatch !== '"v"')))
                    return refusal("PreconditionFailed", 412);
                objects.set(Key, Body as string);
                return Promise.resolve({ ETag: '"v"' });
            }
            if (command instanceof DeleteObjectCommand) objects.delete(command.input.Key ?? "");
            if (command instanceof HeadObjectCommand || command instanceof GetObjectCommand) {
                const stored = objects.get(command.input.Key ?? "");
                if (stored === undefined) return refusal("NotFound", 404);
                return Promise.resolve({ ETag: '"v"', Body: { transformToString: () => Promise.resolve(stored) } });
            }
            return Promise.resolve({});
        };
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        refresh.mockClear();
        const app = express();
        const s3 = {
            send,
            getObject: (input: { Key: string }) => send(new GetObjectCommand({ Bucket: "", ...input })),
        };
        new UploadController(app, new S3FileSystem(s3 as unknown as S3, "bucket"), mapList);
        const bucket = app.listen(0, "127.0.0.1");
        await once(bucket, "listening");
        const address = bucket.address();
        if (!address || typeof address === "string") throw new Error("Missing server address");
        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        archive.append(blank, { name: "map.wam" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");

        const upload = await fetch(`http://127.0.0.1:${address.port}/upload`, { method: "POST", body });
        bucket.close();
        bucket.closeAllConnections();

        expect(upload.status).toBe(500);
        expect(objects.has(key)).toBe(false);
        // Refused for good: no room is told to reload, now or when the write "lands".
        expect(refresh).not.toHaveBeenCalled();
    });

    it("creates the room's file from a ZIP on S3 although a recovery copy starts with its name", async () => {
        const objects = new Set([`${key}.unsaved-${"0".repeat(64)}.bak`]);
        const send = (command: unknown) => {
            if (command instanceof ListObjectsV2Command) {
                const found = [...objects].filter((name) => name.startsWith(command.input.Prefix ?? ""));
                return Promise.resolve({ Contents: found.map((Key) => ({ Key })) });
            }
            if (command instanceof HeadObjectCommand && !objects.has(command.input.Key ?? "")) {
                const missing = { name: "NotFound", $fault: "client" as const, $metadata: { httpStatusCode: 404 } };
                return Promise.reject(new S3ServiceException(missing));
            }
            // A bucket that honours conditional writes, as creating a new file requires.
            if (command instanceof PutObjectCommand) {
                const { Key = "", IfMatch, IfNoneMatch } = command.input;
                if (objects.has(Key) && (IfNoneMatch || (IfMatch && IfMatch !== '"v"'))) {
                    const taken = {
                        name: "PreconditionFailed",
                        $fault: "client" as const,
                        $metadata: { httpStatusCode: 412 },
                    };
                    return Promise.reject(new S3ServiceException(taken));
                }
                objects.add(Key);
            }
            if (command instanceof DeleteObjectCommand) objects.delete(command.input.Key ?? "");
            const found = command instanceof GetObjectCommand && objects.has(command.input.Key ?? "");
            return Promise.resolve(
                found ? { ETag: '"v"', Body: { transformToString: () => Promise.resolve("{}") } } : { ETag: '"v"' }
            );
        };
        const app = express();
        new UploadController(app, new S3FileSystem({ send } as unknown as S3, "bucket"), mapList);
        const bucket = app.listen(0, "127.0.0.1");
        await once(bucket, "listening");
        const address = bucket.address();
        if (!address || typeof address === "string") throw new Error("Missing server address");

        const archive = archiver("zip");
        const chunks: Buffer[] = [];
        archive.on("data", (chunk: Buffer) => chunks.push(chunk));
        const map = await readFile(
            path.join(__dirname, "../../../tests/assets/maps/tests/entity_open_tab_interaction.tmj"),
            "utf8"
        );
        archive.append(map.replace("../../assets/tileset1.png", "tileset1.png"), { name: "map.tmj" });
        archive.append("tiles", { name: "tileset1.png" });
        await archive.finalize();
        const body = new FormData();
        body.append("directory", "/rooms/a");
        body.append("file", new Blob([new Uint8Array(Buffer.concat(chunks))]), "maps.zip");
        const upload = await fetch(`http://127.0.0.1:${address.port}/upload`, { method: "POST", body });
        bucket.close();
        bucket.closeAllConnections();

        expect(upload.status).toBe(200);
        expect([...objects]).toContain(key);
    });
});

it("lets an admitted whole-upload delete finish its nested locks ahead of a folder change and a new edit", async () => {
    const order: string[] = [];
    const upload = editionLocksFor(true, "host/rooms/world").waitForLock("rooms/world/entry/map.wam", async () => {
        await Promise.resolve();
        await withEditionLocks(["rooms/world/a/map.wam"], () => Promise.resolve(order.push("edit")));
    });
    const removing = withDirectoryChange(["rooms/world/a"], () => {
        order.push("remove");
        return Promise.resolve();
    });
    const next = editionLocks.waitForLock("rooms/world/a/new.wam", () => {
        order.push("new");
        return Promise.resolve();
    });
    await Promise.all([upload, removing, next]);
    expect(order).toEqual(["edit", "remove", "new"]);
});

it("blocks a move's descendants and ancestors while an unrelated directory and its edits stay available", async () => {
    const completed: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const moving = withDirectoryChange(["rooms/a", "other/b"], () => gate);
    const change = (root: string) =>
        withDirectoryChange([root], () => {
            completed.push(root);
            return Promise.resolve();
        });
    const nested = change("rooms/a/deeper");
    const parent = change("other");
    const unrelated = change("rooms/a2");
    const edit = editionLocks.waitForLock(sibling, () => {
        completed.push("edit");
        return Promise.resolve();
    });
    await new Promise<void>((resolve) => {
        setImmediate(resolve);
    });
    const beforeRelease = [...completed];
    release();
    await Promise.all([moving, nested, parent, unrelated, edit]);
    expect(beforeRelease).toEqual(["rooms/a2", "edit"]);
    expect(completed).toHaveLength(4);
});

it("moves only the S3 keys covered by the source lock", async () => {
    const changed: string[] = [];
    const send = (command: unknown) => {
        if (command instanceof ListObjectsV2Command)
            return Promise.resolve({ Contents: [{ Key: key }, { Key: sibling }] });
        if (command instanceof CopyObjectCommand || command instanceof DeleteObjectCommand)
            changed.push(String(command.input.Key));
        return Promise.resolve({});
    };
    await new S3FileSystem({ send } as unknown as S3, "bucket").move("rooms/a", "other/");
    expect(changed).toEqual(["other/map.wam", key]);
});
