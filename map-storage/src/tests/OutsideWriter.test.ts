import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapsManager } from "../MapsManager";
import { FileNotFoundError } from "../Upload/FileNotFoundError";
import { fileSystem } from "../fileSystem";
import type { FileSystemInterface } from "../Upload/FileSystemInterface";
import { uploadDetector } from "../Services/UploadDetector";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
});

const key = "universe/world/room/map.wam";
const initial = JSON.stringify({ version: "2.0.0", mapUrl: "map.tmj", entities: {}, areas: [], entityCollections: [] });
const chair = (x: number) => ({ x, y: 20, prefabRef: { collectionName: "Furniture", id: "chair" } });

// A versioned store that refuses a stale write, as S3 does with If-Match.
let stored: string | undefined;
let etag: number;
let copies: Map<string, string>;

/** The old container of a deploy, or a restore: writes the file behind this process's back. */
function otherWriter(change: Record<string, unknown>) {
    stored = JSON.stringify({ ...(JSON.parse(stored ?? initial) as object), ...change });
    etag++;
}

async function place(id: string, x = 10) {
    const map = await mapsManager.getOrLoadGameMap(key);
    await mapsManager.executeCommand(key, "localhost", {
        commandId: "place-" + id,
        execute: () => {
            const wam = map.getWam();
            if (!wam) throw new Error("Missing WAM");
            wam.entities[id] = chair(x);
            return Promise.resolve(undefined);
        },
    });
}

const saved = () => JSON.parse(stored ?? "{}") as { entities: Record<string, unknown> };
const inMemory = () => mapsManager.getGameMap(key)?.getWam()?.entities;

describe("a map file written by another writer", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // The pause between comparisons is per room, and every test here uses the same one.
        (mapsManager as unknown as { comparedAt: Map<string, number> }).comparedAt.clear();
        stored = initial;
        etag = 0;
        copies = new Map();
        const store: FileSystemInterface = fileSystem;
        vi.spyOn(store, "readFileAsString").mockImplementation((_path, version) => {
            if (stored === undefined) return Promise.reject(new FileNotFoundError("gone"));
            if (version) version.etag = String(etag);
            return Promise.resolve(stored);
        });
        vi.spyOn(store, "writeStringAsFile").mockImplementation((_path, content, version) => {
            if (version && (stored === undefined || version.etag !== String(etag))) {
                return Promise.reject(Object.assign(new Error("stale"), { $metadata: { httpStatusCode: 412 } }));
            }
            stored = content;
            etag++;
            if (version) version.etag = String(etag);
            return Promise.resolve();
        });
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockImplementation((path, content) => {
            copies.set(path, content);
            return Promise.resolve(true);
        });
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        mapsManager.clearAfterUpload(key);
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("keeps both sets of changes and goes on saving later edits", async () => {
        await place("first");
        otherWriter({ entities: { peer: chair(1) } });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(Object.keys(saved().entities).sort()).toEqual(["first", "peer"]);
        expect(Object.keys(inMemory() ?? {}).sort()).toEqual(["first", "peer"]);

        await place("later");
        await vi.advanceTimersByTimeAsync(15_000);
        expect(Object.keys(saved().entities).sort()).toEqual(["first", "later", "peer"]);
        expect(copies.size).toBe(0);
    });

    it("does not bring back what was deleted after a save with a lost reply was confirmed", async () => {
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((_path, content) => {
            stored = content;
            etag++;
            return Promise.reject(new Error("reply lost"));
        });
        await place("first");
        await vi.advanceTimersByTimeAsync(15_000);
        await mapsManager.confirmWithStore(key);

        const map = await mapsManager.getOrLoadGameMap(key);
        delete map.getWam()?.entities.first;
        otherWriter({ entities: { ...saved().entities, peer: chair(1) } });
        await mapsManager.flushLoadedMaps();
        expect(Object.keys(saved().entities)).toEqual(["peer"]);
    });

    it("does not bring back what was deleted since a lost-reply save that another writer then saved over", async () => {
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((_path, content) => {
            stored = content;
            etag++;
            return Promise.reject(new Error("reply lost"));
        });
        await place("first");
        await vi.advanceTimersByTimeAsync(15_000);
        const map = await mapsManager.getOrLoadGameMap(key);
        delete map.getWam()?.entities.first;
        otherWriter({ entities: { ...saved().entities, peer: chair(1) } });
        await mapsManager.flushLoadedMaps();
        expect(Object.keys(saved().entities)).toEqual(["peer"]);
    });

    it("leaves out what was deleted since a lost-reply save when a file is about to be replaced", async () => {
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((_path, content) => {
            stored = content;
            etag++;
            return Promise.reject(new Error("reply lost"));
        });
        await place("first");
        await vi.advanceTimersByTimeAsync(15_000);
        const map = await mapsManager.getOrLoadGameMap(key);
        delete map.getWam()?.entities.first;
        otherWriter({ entities: { ...saved().entities, peer: chair(1) } });

        const kept = JSON.parse(await mapsManager.withUnsaved(key, stored ?? "")) as { entities: object };
        expect(Object.keys(kept.entities)).toEqual(["peer"]);
    });

    it("counts only the room details that show as known after a lost reply", async () => {
        const details = async (commandId: string, metadata: { name: string; description?: string }) => {
            const map = await mapsManager.getOrLoadGameMap(key);
            await mapsManager.executeCommand(key, "localhost", {
                commandId,
                execute: () => {
                    const wam = map.getWam();
                    if (!wam) throw new Error("Missing WAM");
                    wam.metadata = metadata;
                    return Promise.resolve(undefined);
                },
            });
        };
        // A write that never gets there: another writer saves details of its own instead.
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce(() => Promise.reject(new Error("reply lost")));
        await details("both", { name: "Mine", description: "Draft" });
        await vi.advanceTimersByTimeAsync(15_000);
        await details("name only", { name: "Mine" });
        // It does have the draft description, as if that part of the write had been seen.
        otherWriter({ metadata: { name: "Theirs", description: "Their own words" } });
        await mapsManager.flushLoadedMaps();

        expect((saved() as unknown as { metadata: object }).metadata).toEqual({
            name: "Mine",
            description: "Their own words",
        });
    });

    it("takes another writer's return to an older value once a later save is confirmed", async () => {
        await place("desk", 10);
        await vi.advanceTimersByTimeAsync(15_000);
        vi.mocked(fileSystem.writeStringAsFile)
            .mockImplementationOnce(() => Promise.reject(new Error("store unavailable")))
            .mockImplementationOnce((_path, content) => {
                stored = content;
                etag++;
                return Promise.reject(new Error("reply lost"));
            });
        await place("desk", 20);
        await vi.advanceTimersByTimeAsync(15_000);
        await place("desk", 30);
        await vi.advanceTimersByTimeAsync(15_000);
        await mapsManager.confirmWithStore(key);

        otherWriter({ entities: { desk: chair(20) } });
        await mapsManager.flushLoadedMaps();
        expect(saved().entities.desk).toEqual(chair(20));
    });

    it("finishes the shutdown save after another writer changed the file", async () => {
        await place("first");
        otherWriter({ entities: { peer: chair(1) } });
        await mapsManager.flushLoadedMaps();
        expect(Object.keys(saved().entities).sort()).toEqual(["first", "peer"]);
    });

    it("asks the people in the room to reload when the other writer's changes are merged in", async () => {
        const refresh = vi.spyOn(uploadDetector, "refresh").mockResolvedValue(undefined);
        const wamUrl = "http://localhost/universe/world/room/map.wam";
        mapsManager.rememberWamUrl(key, wamUrl);
        await place("first");
        await vi.advanceTimersByTimeAsync(15_000);
        expect(refresh).not.toHaveBeenCalled();
        otherWriter({ entities: { ...saved().entities, peer: chair(1) } });
        await place("later");
        await vi.advanceTimersByTimeAsync(15_000);
        expect(refresh.mock.calls).toEqual([[wamUrl]]);
    });

    it("keeps a copy of their version when both changed the same object", async () => {
        await place("desk", 10);
        otherWriter({ entities: { desk: chair(99) } });
        const theirs = stored;
        await mapsManager.flushLoadedMaps();
        expect(saved().entities.desk).toEqual(chair(10));
        expect([...copies]).toEqual([[expect.stringMatching(/map\.wam\.replaced-[0-9a-f]{64}\.bak$/), theirs]]);
        const plain = createHash("sha256")
            .update(theirs ?? "")
            .digest("hex");
        expect([...copies.keys()][0]).not.toContain(plain.slice(0, 12));
    });

    it("keeps a copy of our version when an older file is written back", async () => {
        const older = JSON.parse(initial) as Record<string, unknown>;
        await place("NEW");
        await vi.advanceTimersByTimeAsync(15_000);
        otherWriter(older);
        await place("after");
        await mapsManager.flushLoadedMaps();
        expect(Object.keys(saved().entities)).toEqual(["after"]);
        const kept = [...copies.values()].map((copy) => (JSON.parse(copy) as { entities: object }).entities);
        expect(kept).toContainEqual(expect.objectContaining({ NEW: chair(10) }));
        expect([...copies.keys()]).toEqual([expect.stringMatching(/map\.wam\.replaced-[0-9a-f]{64}\.bak$/)]);
    });

    it("does not bring back a removed file, and keeps the unsaved copy beside it", async () => {
        await place("first");
        stored = undefined;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(stored).toBeUndefined();
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect([...copies.keys()]).toEqual([expect.stringMatching(/\.unsaved-[0-9a-f]{64}\.bak$/)]);
    });

    it("ends the shutdown save, keeping a copy, when a room with an unconfirmed write is gone", async () => {
        await place("first");
        mapsManager.markPendingPatch(key, "unconfirmed");
        stored = undefined;

        await mapsManager.flushLoadedMaps();

        expect(stored).toBeUndefined();
        expect([...copies.keys()]).toEqual([expect.stringMatching(/\.unsaved-[0-9a-f]{64}\.bak$/)]);
    });

    it("does not send readers of the other writer's file what that file was built on", async () => {
        const sent = async (id: string, x = 10) => {
            await place(id, x);
            mapsManager.addCommandToQueue(key, { id: "place-" + id, editMapMessage: undefined });
        };
        const after = (id: string) => mapsManager.getCommandsNewerThan(key, id).map((command) => command.id);
        await sent("first");
        await mapsManager.saveMapNow(key, true);
        // They moved what we had saved: sending it again would put it back.
        otherWriter({
            ...(JSON.parse(stored ?? "{}") as object),
            lastCommandId: "their-command",
            entities: { first: chair(99) },
        });
        await sent("later");
        await mapsManager.flushLoadedMaps();

        expect(saved().entities).toEqual({ first: chair(99), later: chair(10) });
        expect(after("their-command")).toEqual(["place-later"]);
        expect(after("place-first")).toEqual(["place-later"]);
        // Someone who read our copy before either command still needs both.
        expect(after("older")).toEqual(["place-first", "place-later"]);
    });

    it("shows another writer's save to readers of a map that was not edited", async () => {
        await mapsManager.getOrLoadGameMap(key);
        otherWriter({ entities: { peer: chair(1) } });
        await vi.advanceTimersByTimeAsync(15_000);
        mapsManager.refreshFromStore(key);
        await vi.advanceTimersByTimeAsync(0);
        expect(inMemory()).toEqual({ peer: chair(1) });
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
    });

    it("merges the other writer's file, rather than dropping unsaved edits, when told of an upload", async () => {
        const wamUrl = "http://localhost/universe/world/room/map.wam";
        // Each notification comes back here through a Back server.
        const refresh = vi.spyOn(uploadDetector, "refresh").mockResolvedValue(undefined);
        mapsManager.rememberWamUrl(key, wamUrl);
        await place("first");
        otherWriter({ entities: { peer: chair(1) } });

        await mapsManager.clearAfterUploadNotification(key);
        await mapsManager.clearAfterUploadNotification(key);

        expect(Object.keys(inMemory() ?? {}).sort()).toEqual(["first", "peer"]);
        expect(refresh.mock.calls).toEqual([[wamUrl]]);
        expect(copies.size).toBe(0);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(Object.keys(saved().entities).sort()).toEqual(["first", "peer"]);
    });

    it("keeps a copy and leaves the file removed when told of a deletion", async () => {
        await place("first");
        stored = undefined;
        await mapsManager.clearAfterUploadNotification(key);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(stored).toBeUndefined();
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect([...copies.keys()]).toEqual([expect.stringMatching(/\.unsaved-[0-9a-f]{64}\.bak$/)]);
    });

    it("confirms the copy in memory against the file without waiting for the next check", async () => {
        await mapsManager.getOrLoadGameMap(key);
        await mapsManager.confirmWithStore(key);
        expect(inMemory()).toEqual({});

        otherWriter({ entities: { peer: chair(1) } });
        await mapsManager.confirmWithStore(key);

        expect(inMemory()).toEqual({ peer: chair(1) });
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
    });

    it("confirms a recovery check on a store without conditional writes", async () => {
        const read = vi.spyOn(fileSystem, "readFileAsString").mockImplementation(() => Promise.resolve(stored ?? ""));
        await mapsManager.getOrLoadGameMap(key);
        otherWriter({ entities: { peer: chair(1) } });

        await mapsManager.confirmWithStore(key);
        expect(inMemory()).toEqual({ peer: chair(1) });

        read.mockRejectedValue(new Error("store unavailable"));
        await expect(mapsManager.confirmWithStore(key)).rejects.toThrow("store unavailable");
    });

    /** A local disk, or a bucket without conditional writes: no ETag, every write replaces the file. */
    function withoutConditionalWrites() {
        const store: FileSystemInterface = fileSystem;
        vi.spyOn(store, "readFileAsString").mockImplementation(() => Promise.resolve(stored ?? ""));
        return vi.spyOn(store, "writeStringAsFile").mockImplementation((_path, content) => {
            stored = content;
            return Promise.resolve();
        });
    }

    it("leaves a half written file for the next save to repair, on a store without conditional writes", async () => {
        withoutConditionalWrites().mockImplementationOnce((_path, content) => {
            stored = content.slice(0, content.length / 2);
            return Promise.reject(new Error("disk full"));
        });
        await place("first");
        await vi.advanceTimersByTimeAsync(15_000);

        await expect(mapsManager.confirmWithStore(key)).rejects.toThrow("Save unconfirmed");
        expect(Object.keys(inMemory() ?? {})).toEqual(["first"]);

        await vi.advanceTimersByTimeAsync(15_000);
        expect(Object.keys(saved().entities)).toEqual(["first"]);
        await mapsManager.confirmWithStore(key);
        expect(copies.size).toBe(0);
    });

    it("does not take its own unconfirmed save for another writer's, without conditional writes", async () => {
        withoutConditionalWrites()
            .mockImplementationOnce((_path, content) => {
                stored = content;
                return Promise.reject(new Error("reply lost"));
            })
            .mockImplementationOnce(() => Promise.reject(new Error("store unavailable")));
        await place("first");
        await vi.advanceTimersByTimeAsync(15_000);
        const map = await mapsManager.getOrLoadGameMap(key);
        delete map.getWam()?.entities.first;
        await vi.advanceTimersByTimeAsync(15_000);

        await expect(mapsManager.confirmWithStore(key)).rejects.toThrow("Save unconfirmed");
        expect(inMemory()).toEqual({});

        await vi.advanceTimersByTimeAsync(15_000);
        expect(saved().entities).toEqual({});
    });

    it("forgets a refused write even when it cannot read the file again, and reads before the next one", async () => {
        await place("first");
        const write = vi.mocked(fileSystem.writeStringAsFile);
        const read = vi.mocked(fileSystem.readFileAsString);
        write.mockRejectedValueOnce(Object.assign(new Error("stale"), { $metadata: { httpStatusCode: 412 } }));
        read.mockRejectedValueOnce(new Error("unreachable"));
        await expect(mapsManager.saveMapNow(key)).rejects.toThrow("unreachable");
        const records = (mapsManager as unknown as { persisted: WeakMap<object, { pending?: string }> }).persisted;
        const map = await mapsManager.getOrLoadGameMap(key);
        expect(records.get(map)?.pending).toBeUndefined();
        write.mockClear();
        read.mockClear();

        await mapsManager.saveMapNow(key);

        expect(read).toHaveBeenCalledOnce();
        expect(write).toHaveBeenCalledOnce();
        expect(Object.keys(saved().entities)).toEqual(["first"]);
        expect(copies.size).toBe(0);
    });

    it("saves again when the read after a write conflict fails, with no autosave running", async () => {
        const map = await mapsManager.getOrLoadGameMap(key);
        const wam = map.getWam();
        if (!wam) throw new Error("Missing WAM");
        // As a whole-upload deletion does: change the copy in memory and save it, without an editor command.
        wam.entities.mine = chair(1);
        otherWriter({ entities: { peer: chair(2) } });
        vi.spyOn(fileSystem, "readFileAsString").mockRejectedValueOnce(new Error("store unavailable"));
        await expect(mapsManager.saveMapNow(key)).rejects.toThrow("store unavailable");

        await vi.advanceTimersByTimeAsync(15_000);
        expect(Object.keys(saved().entities).sort()).toEqual(["mine", "peer"]);
    });

    it("shares one later read among the recovery checks that arrive during one", async () => {
        await mapsManager.getOrLoadGameMap(key);
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const read = vi.spyOn(fileSystem, "readFileAsString").mockImplementationOnce(async () => {
            const before = stored ?? "";
            await held;
            return before;
        });
        read.mockClear();
        const first = mapsManager.confirmWithStore(key);
        await vi.advanceTimersByTimeAsync(0);
        otherWriter({ entities: { peer: chair(1) } });
        const later = [1, 2, 3, 4, 5].map(() => mapsManager.confirmWithStore(key));
        await vi.advanceTimersByTimeAsync(0);
        expect(read).toHaveBeenCalledTimes(1);

        release();
        await Promise.all([first, ...later]);

        // The held read, then one shared comparison: a look without the lock and the read under it.
        expect(read).toHaveBeenCalledTimes(3);
        expect(inMemory()).toEqual({ peer: chair(1) });
    });

    it("compares a room with its file at most once a second, however many ask", async () => {
        await mapsManager.getOrLoadGameMap(key);
        const read = vi.spyOn(fileSystem, "readFileAsString");
        await mapsManager.confirmWithStore(key);
        read.mockClear();
        const asks = Promise.all([1, 2, 3].map(() => mapsManager.confirmWithStore(key)));
        // The pause is a real one.
        await delay(300);
        expect(read).not.toHaveBeenCalled();
        await asks;
        // One shared look for all three.
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("keeps that pause when a comparison puts a new copy in memory", async () => {
        const before = await mapsManager.getOrLoadGameMap(key);
        otherWriter({ entities: { peer: chair(1) } });
        await mapsManager.confirmWithStore(key);
        expect(await mapsManager.getOrLoadGameMap(key)).not.toBe(before);
        const read = vi.spyOn(fileSystem, "readFileAsString");
        const next = mapsManager.confirmWithStore(key);
        await delay(300);
        expect(read).not.toHaveBeenCalled();
        await next;
    });
});
