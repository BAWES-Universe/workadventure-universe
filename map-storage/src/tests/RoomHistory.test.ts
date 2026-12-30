import * as os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
    DeleteObjectCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    NoSuchKey,
    PutObjectCommand,
    type S3,
} from "@aws-sdk/client-s3";
import * as fs from "fs-extra";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareRooms, readRooms } from "../Scripts/roomCounts";
import { DiskFileSystem } from "../Upload/DiskFileSystem";
import { isHistoryCopy, isRecoveryCopy } from "../Upload/RecoveryCopy";
import { S3FileSystem } from "../Upload/S3FileSystem";

const KEY = "world/office/map.wam";
const room = (...areas: string[]) => JSON.stringify({ areas: areas.map((id) => ({ id })), entities: {} });

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
});

describe("Room history", () => {
    let directory: string;
    let files: DiskFileSystem;

    const copies = async () =>
        (await files.listFiles("__history/world/office/"))
            .filter(isHistoryCopy)
            .sort()
            .map((name) => fs.readFileSync(path.join(directory, "__history/world/office", name), "utf-8"));

    beforeEach(async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-"));
        files = new DiskFileSystem(directory);
        await files.writeStringAsFileIfAbsent(KEY, room("lobby", "desk"));
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    });

    afterEach(async () => {
        vi.useRealTimers();
        await fs.remove(directory);
    });

    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

    it("keeps what a blank room would have replaced", async () => {
        await files.writeStringAsFile(KEY, room());
        expect(await copies()).toEqual([room("lobby", "desk")]);
    });

    it("keeps one copy in ten minutes of ordinary edits", async () => {
        await files.writeStringAsFile(KEY, room("lobby", "desk", "a"));
        later(15_000);
        await files.writeStringAsFile(KEY, room("lobby", "desk", "a", "b"));
        expect(await copies()).toHaveLength(1);
        later(10 * 60 * 1000);
        await files.writeStringAsFile(KEY, room("lobby", "desk", "a", "b", "c"));
        expect(await copies()).toHaveLength(2);
    });

    it("keeps a copy every time something is removed", async () => {
        await files.writeStringAsFile(KEY, room("lobby", "desk", "a"));
        later(15_000);
        await files.writeStringAsFile(KEY, room("lobby"));
        expect(await copies()).toEqual([room("lobby", "desk"), room("lobby", "desk", "a")]);
    });

    it("keeps a copy of a room's file before it is deleted", async () => {
        await files.deleteFiles(KEY);
        expect(await copies()).toEqual([room("lobby", "desk")]);
    });

    it("keeps a copy when a folder is replaced or deleted, and leaves the history in place", async () => {
        await files.writeStringAsFile(KEY, room("lobby"));
        later(1000);
        await files.deleteFilesExceptWAM("world/office", []);
        await files.deleteFiles("world/office");
        expect(await copies()).toEqual([room("lobby", "desk"), room("lobby")]);
    });

    it("drops copies older than 30 days, and always leaves ten", async () => {
        for (let i = 0; i < 12; i++) {
            // eslint-disable-next-line no-await-in-loop
            await files.writeStringAsFile(KEY, room(`a${i}`));
            later(1000);
        }
        expect(await copies()).toHaveLength(12);
        later(31 * 24 * 60 * 60 * 1000);
        await files.writeStringAsFile(KEY, room("new"));
        expect(await copies()).toHaveLength(10);
    });

    it("does not replace a room when what it would remove cannot be copied", async () => {
        vi.spyOn(files, "writeStringAsFileIfAbsent").mockRejectedValue(new Error("SlowDown"));
        await expect(files.writeStringAsFile(KEY, room())).rejects.toThrow("SlowDown");
        expect(await files.readFileAsString(KEY)).toBe(room("lobby", "desk"));
    });

    it("never serves a copy, and leaves it out of the rooms", async () => {
        await files.writeStringAsFile(KEY, room());
        const [name] = (await files.listFiles("__history/world/office/")).filter(isHistoryCopy);
        expect(isRecoveryCopy(`__history/world/office/${name}`)).toBe(true);
        expect(await files.listFiles("", ".wam")).toEqual([KEY]);
    });

    it("fails the release check for a room that lost areas, and only for that", async () => {
        const before = await readRooms(files);
        await files.writeStringAsFile(KEY, room("lobby", "desk", "new"));
        expect(compareRooms(before, await readRooms(files))).toEqual([]);
        await files.writeStringAsFile(KEY, room("new"));
        expect(compareRooms(before, await readRooms(files))).toEqual([`${KEY}: lost 2 area(s) and 0 object(s)`]);
        expect(compareRooms(before, {})).toEqual([`${KEY}: the room's file is gone`]);
    });

    it.each(["world/office", "world", "", "/", ".", "./"])(
        "copies every room before a folder is deleted (%s)",
        async (folder) => {
            await files.writeStringAsFileIfAbsent("world/office/annex/map.wam", room("annex"));
            await files.deleteFiles(folder);
            expect(await files.listFiles("", ".wam")).toEqual([]);
            expect((await copies()).sort()).toEqual([room("annex"), room("lobby", "desk")]);
            expect((await files.listFiles("__history/")).filter(isHistoryCopy)).toHaveLength(2);
            // Deleting everything again, the history included by name, takes no copy away.
            await files.deleteFiles("");
            await files.deleteFiles("__history");
            expect((await files.listFiles("__history/")).filter(isHistoryCopy)).toHaveLength(2);
        }
    );

    it("lets only the owner read a copy", async () => {
        await files.writeStringAsFile(KEY, room());
        const [name] = (await files.listFiles("__history/world/office/")).filter(isHistoryCopy);
        expect((await fs.stat(path.join(directory, "__history/world/office", name))).mode & 0o777).toBe(0o600);
    });

    it("leaves every room in place when one of them cannot be copied", async () => {
        await files.writeStringAsFileIfAbsent("world/office/b.wam", room("b"));
        const write = files.writeStringAsFileIfAbsent.bind(files);
        vi.spyOn(files, "writeStringAsFileIfAbsent")
            .mockImplementationOnce(write)
            .mockRejectedValue(new Error("SlowDown"));
        await expect(files.deleteFiles("world/office")).rejects.toThrow("SlowDown");
        await expect(files.deleteFilesExceptWAM("world/office", [])).rejects.toThrow("SlowDown");
        expect(await files.listFiles("", ".wam")).toHaveLength(2);
    });

    it("starts no removal it does not wait for", async () => {
        await files.writeStringAsFileIfAbsent("world/office/b.wam", room("b"));
        const write = files.writeStringAsFileIfAbsent.bind(files);
        vi.spyOn(files, "writeStringAsFileIfAbsent")
            .mockImplementationOnce(write)
            .mockRejectedValue(new Error("SlowDown"));
        const removed = vi.fn();
        await expect(files.deleteFilesExceptWAM("world/office", [], removed)).rejects.toThrow("SlowDown");
        await delay(20);
        expect(removed).not.toHaveBeenCalled();
    });

    it("keeps every version saved within one millisecond", async () => {
        await files.writeStringAsFile(KEY, room("lobby"));
        await files.writeStringAsFile(KEY, room());
        expect((await copies()).sort()).toEqual([room("lobby", "desk"), room("lobby")].sort());
    });

    it("never counts a taken name as a copy", async () => {
        vi.spyOn(files, "writeStringAsFileIfAbsent").mockResolvedValue(false);
        await expect(files.writeStringAsFile(KEY, room())).rejects.toThrow("free name");
        expect(await files.readFileAsString(KEY)).toBe(room("lobby", "desk"));
    });

    it("keeps apart two rooms whose long names are cut to the same one", async () => {
        const [first, second] = ["1", "2"].map((end) => `world/office/${"a".repeat(220)}${end}.wam`);
        await files.writeStringAsFileIfAbsent(first, room("first"));
        await files.writeStringAsFileIfAbsent(second, room("second"));
        await files.writeStringAsFile(first, room());
        for (let i = 0; i < 12; i++) {
            later(1000);
            // eslint-disable-next-line no-await-in-loop
            await files.writeStringAsFile(second, room(`b${i}`));
        }
        later(31 * 24 * 60 * 60 * 1000);
        await files.writeStringAsFile(second, room("new"));
        // The other room's pruning leaves the first one's only copy.
        expect(await copies()).toContain(room("first"));
    });

    it("fails the release check for an unreadable room, old or new", () => {
        const fine = { areas: [], entities: [] };
        expect(compareRooms({}, { "a.wam": null })).toEqual(["a.wam: cannot be read"]);
        expect(compareRooms({ "a.wam": null }, { "a.wam": fine })).toEqual([
            "a.wam: the first snapshot could not read it, so nothing can be compared",
        ]);
    });

    describe("on an S3 store", () => {
        const store = (names: string[], refuseCopy: number) => {
            const objects = new Map(names.map((name) => [name, room(name)]));
            const reads: string[] = [];
            let copied = 0;
            const missing = () =>
                Promise.reject(new NoSuchKey({ message: "none", $metadata: { httpStatusCode: 404 } }));
            const send = (command: unknown) => {
                if (command instanceof ListObjectsV2Command) {
                    // Two keys to a page.
                    const found = [...objects.keys()]
                        .filter((name) => name.startsWith(command.input.Prefix ?? ""))
                        .sort()
                        .filter((name) => name > (command.input.ContinuationToken ?? ""));
                    const page = found.slice(0, 2);
                    return Promise.resolve({
                        Contents: page.map((Key) => ({ Key })),
                        IsTruncated: found.length > 2,
                        NextContinuationToken: page.at(-1),
                    });
                }
                if (command instanceof HeadObjectCommand) {
                    return objects.has(command.input.Key ?? "") ? Promise.resolve({}) : missing();
                }
                if (command instanceof GetObjectCommand) {
                    reads.push(command.input.Key ?? "");
                    return Promise.resolve({ Body: "{}" });
                }
                if (command instanceof PutObjectCommand) {
                    const Key = command.input.Key ?? "";
                    if (Key.startsWith("__history/") && ++copied === refuseCopy) {
                        return Promise.reject(new Error("SlowDown"));
                    }
                    objects.set(Key, command.input.Body as string);
                    return Promise.resolve({ ETag: "1" });
                }
                if (command instanceof DeleteObjectsCommand) {
                    for (const { Key } of command.input.Delete?.Objects ?? []) objects.delete(Key ?? "");
                    return Promise.resolve({});
                }
                if (command instanceof DeleteObjectCommand) objects.delete(command.input.Key ?? "");
                return Promise.resolve({});
            };
            const getObject = ({ Key }: { Key: string }) => {
                const content = objects.get(Key);
                if (content === undefined) return missing();
                return Promise.resolve({ Body: { transformToString: () => Promise.resolve(content) } });
            };
            const s3 = new S3FileSystem({ send, getObject } as unknown as S3, "bucket");
            // The bucket check is its own test's business.
            vi.spyOn(s3, "assertCanCreate").mockResolvedValue(undefined);
            const rooms = () => [...objects.keys()].filter((name) => name.endsWith(".wam"));
            const history = () => [...objects.keys()].filter(isHistoryCopy);
            return { s3, rooms, history, reads };
        };
        const names = ["w/a.wam", "w/b.png", "w/c/d.wam", "w/e.png", "w/f.wam"];

        it("copies every room on every page before a folder is deleted", async () => {
            const { s3, rooms, history } = store(names, 0);
            await s3.deleteFiles("w");
            expect(rooms()).toEqual([]);
            expect(history()).toHaveLength(3);
            await s3.deleteFiles("__history");
            expect(history()).toHaveLength(3);
        });

        it.each(["delete", "replace"])("removes nothing when the second copy fails (%s)", async (how) => {
            const { s3, rooms } = store(names, 2);
            const removed = vi.fn();
            const done = how === "delete" ? s3.deleteFiles("w", removed) : s3.deleteFilesExceptWAM("w", [], removed);
            await expect(done).rejects.toThrow("SlowDown");
            expect(rooms()).toHaveLength(3);
            expect(removed).not.toHaveBeenCalled();
        });

        it("fetches no history copy for a download", async () => {
            const { s3, reads } = store(names, 0);
            await s3.deleteFiles("w/a.wam");
            reads.length = 0;
            await s3.archiveDirectory({ append: vi.fn() } as never, "");
            expect(reads.filter(isHistoryCopy)).toEqual([]);
            expect(reads).toContain("w/f.wam");
        });
    });
});
