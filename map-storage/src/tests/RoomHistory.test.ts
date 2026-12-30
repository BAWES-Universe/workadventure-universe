import * as os from "node:os";
import path from "node:path";
import * as fs from "fs-extra";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareRooms, readRooms } from "../Scripts/roomCounts";
import { DiskFileSystem } from "../Upload/DiskFileSystem";
import { isHistoryCopy, isRecoveryCopy } from "../Upload/RecoveryCopy";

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
});
