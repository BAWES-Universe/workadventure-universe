import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateWAMMetadataCommand } from "@workadventure/map-editor";
import { WAMVersionHash } from "@workadventure/map-editor/src/WAMVersionHash";
import { mapsManager } from "../MapsManager";
import { editionLocks } from "../Services/EditionLocks";
import { FileNotFoundError } from "../Upload/FileNotFoundError";
import { WebHookService } from "../Services/WebHookService";
import { fileSystem } from "../fileSystem";
import { uploadDetector } from "../Services/UploadDetector";
import { RECOVERY_COPY } from "../Upload/RecoveryCopy";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
    process.env.ENABLE_WEB_HOOK = "true";
});

const key = "universe/world/room/map.wam";
const initial = JSON.stringify({ version: "1.0.0", mapUrl: "map.tmj", entities: {}, areas: [], entityCollections: [] });
const chair = { x: 10, y: 20, prefabRef: { collectionName: "Furniture", id: "chair" } };
let stored: string;

async function edit() {
    const map = await mapsManager.getOrLoadGameMap(key);
    await mapsManager.executeCommand(key, "localhost", {
        commandId: "place-chair",
        execute: () => {
            const wam = map.getWam();
            if (!wam) throw new Error("Missing WAM");
            wam.entities.chair = chair;
            return Promise.resolve();
        },
    });
}

describe("saving loaded maps", () => {
    const callWebHook = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(WebHookService.prototype, "callWebHook").mockImplementation(callWebHook.mockClear());
        stored = initial;
        vi.spyOn(fileSystem, "readFileAsString").mockImplementation(() => Promise.resolve(stored));
        vi.spyOn(fileSystem, "writeStringAsFile").mockImplementation((...args) => {
            stored = args[1];
            return Promise.resolve();
        });
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockResolvedValue(true);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        mapsManager.clearAfterUpload(key);
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("repairs from the latest unsaved metadata instead of the previous name on disk", async () => {
        const wam = (await mapsManager.getOrLoadGameMap(key)).getWam();
        if (!wam) throw new Error("Missing WAM");
        stored = JSON.stringify({ version: WAMVersionHash, maps: {} });
        vi.mocked(fileSystem.readFileAsString).mockImplementation((path) =>
            Promise.resolve(path === key ? initial : stored)
        );
        const rename = (name: string) =>
            mapsManager.executeCommand(key, "localhost", new UpdateWAMMetadataCommand(wam, { name }));
        await rename("First");
        expect((await mapsManager.mapListService.readCacheFile("localhost")).maps[key].metadata?.name).toBe("First");
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("cache unavailable"));
        await rename("Second");
        expect((await mapsManager.mapListService.readCacheFile("localhost")).maps[key].metadata?.name).toBe("Second");
        expect(JSON.parse(stored)).toMatchObject({ maps: { [key]: { metadata: { name: "Second" } } } });
    });

    it("has the map list checked after merging another writer's file", async () => {
        vi.mocked(fileSystem.readFileAsString).mockImplementation((_path, version) => {
            if (version) version.etag = '"etag"';
            return Promise.resolve(stored);
        });
        vi.spyOn(uploadDetector, "refresh").mockResolvedValue(undefined);
        const queued = vi.spyOn(mapsManager.mapListService, "queueRemovalRepairs").mockResolvedValue(undefined);
        mapsManager.rememberWamUrl(key, `http://localhost/${key}`);
        await edit();
        stored = JSON.stringify({ ...(JSON.parse(initial) as object), mapUrl: "restored.tmj" });
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(
            Object.assign(new Error("changed"), { $metadata: { httpStatusCode: 412 } })
        );

        await mapsManager.saveMapNow(key);

        expect(JSON.parse(stored)).toMatchObject({ mapUrl: "restored.tmj", entities: { chair } });
        expect(queued).toHaveBeenCalledWith("localhost", [key]);
    });

    it("has the map list checked when the merge keeps the editor's copy as it is", async () => {
        vi.mocked(fileSystem.readFileAsString).mockImplementation((_path, version) => {
            if (version) version.etag = '"etag"';
            return Promise.resolve(stored);
        });
        const refresh = vi.spyOn(uploadDetector, "refresh").mockResolvedValue(undefined);
        const queued = vi.spyOn(mapsManager.mapListService, "queueRemovalRepairs").mockResolvedValue(undefined);
        mapsManager.rememberWamUrl(key, `http://localhost/${key}`);
        await edit();
        // Another writer's file, which adds nothing the editor copy lacks or differs from.
        stored = JSON.stringify(JSON.parse(initial), null, 4);
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(
            Object.assign(new Error("changed"), { $metadata: { httpStatusCode: 412 } })
        );

        await mapsManager.saveMapNow(key);

        expect(queued).toHaveBeenCalledWith("localhost", [key]);
        expect(refresh).not.toHaveBeenCalled();
    });

    it.each([false, true])("verifies an uncertain delete before repairing metadata (present: %s)", async (present) => {
        const wam = (await mapsManager.getOrLoadGameMap(key)).getWam();
        if (!wam) throw new Error("Missing WAM");
        stored = JSON.stringify({ version: WAMVersionHash, maps: {} });
        vi.mocked(fileSystem.readFileAsString).mockImplementation((path) =>
            Promise.resolve(path === key ? initial : stored)
        );
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("cache unavailable"));
        await mapsManager.executeCommand(key, "localhost", new UpdateWAMMetadataCommand(wam, { name: "Pending" }));
        vi.spyOn(fileSystem, "isFile")
            .mockRejectedValueOnce(new Error("delete uncertain"))
            .mockRejectedValueOnce(new Error("still uncertain"))
            .mockResolvedValue(present);
        await expect(mapsManager.recheckRemoval(key)).rejects.toThrow("delete uncertain");
        expect((await mapsManager.mapListService.readCacheFile("localhost")).maps).toEqual({});
        expect(fileSystem.writeStringAsFile).toHaveBeenCalledOnce();
        expect(callWebHook).not.toHaveBeenCalled();

        const repaired = await mapsManager.mapListService.readCacheFile("localhost");
        if (present) expect(repaired.maps[key].metadata?.name).toBe("Pending");
        else expect(repaired.maps).toEqual({});
        expect(callWebHook).toHaveBeenCalledOnce();
        expect(callWebHook).toHaveBeenCalledWith("localhost", key, present ? "update" : "delete");
    });

    it.each([true, false])(
        "repairs from the durable file after another writer changed it (still exists: %s)",
        async (exists) => {
            vi.mocked(fileSystem.readFileAsString).mockImplementationOnce((_path, version) => {
                if (version) version.etag = '"original"';
                return Promise.resolve(initial);
            });
            const wam = (await mapsManager.getOrLoadGameMap(key)).getWam();
            if (!wam) throw new Error("Missing WAM");
            const replacement = JSON.stringify({ ...wam, mapUrl: "peer.tmj", metadata: { name: "Peer" } });
            stored = JSON.stringify({ version: WAMVersionHash, maps: {} });
            vi.mocked(fileSystem.readFileAsString).mockImplementation((path) => {
                if (path === key && !exists) return Promise.reject(new FileNotFoundError("Deleted"));
                return Promise.resolve(path === key ? replacement : stored);
            });
            vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("cache unavailable"));
            await mapsManager.executeCommand(key, "localhost", new UpdateWAMMetadataCommand(wam, { name: "Stale" }));
            const repaired = await mapsManager.mapListService.readCacheFile("localhost");
            if (exists) expect(repaired.maps[key]).toMatchObject({ mapUrl: "peer.tmj", metadata: { name: "Peer" } });
            else expect(repaired.maps[key]).toBeUndefined();
            expect(callWebHook).toHaveBeenCalledWith("localhost", key, exists ? "update" : "delete");
        }
    );

    it.each(["autosave", "shutdown"])("reconciles a committed PATCH at %s after losing both replies", async (when) => {
        const wam = (await mapsManager.getOrLoadGameMap(key)).getWam();
        stored = JSON.stringify({ ...wam, mapUrl: "new.tmj" });
        const notify = vi.fn();
        mapsManager.markPendingPatch(key, stored, notify);
        if (when === "shutdown") await mapsManager.flushLoadedMaps();
        else await vi.advanceTimersByTimeAsync(15_000);
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledOnce();
    });

    it("does not evict a changed editor when a late PATCH read finally succeeds", async () => {
        await edit();
        const published = JSON.stringify({ ...mapsManager.getUnsavedWam(key), mapUrl: "new.tmj" });
        const notify = vi.fn();
        mapsManager.markPendingPatch(key, published, notify);
        mapsManager.addCommandToQueue(key, { id: "next", editMapMessage: undefined });
        expect(() => mapsManager.reconcilePendingPatch(key, published)).toThrow("Editor changed");
        expect(mapsManager.getUnsavedWam(key)).toMatchObject({ lastCommandId: "next", entities: { chair } });
        expect(notify).not.toHaveBeenCalled();
    });

    it("refuses a rights check on a pending PATCH and reads the committed areas after reconciliation", async () => {
        const original = await mapsManager.getOrLoadGameMap(key);
        const area = {
            id: "restricted",
            name: "Restricted",
            x: 0,
            y: 0,
            width: 32,
            height: 32,
            visible: true,
            properties: [],
        };
        stored = JSON.stringify({ ...original.getWam(), areas: [area] });
        mapsManager.markPendingPatch(key, stored);
        await expect(mapsManager.readGameMap(key)).rejects.toThrow("Map change unconfirmed");
        await vi.advanceTimersByTimeAsync(15_000);
        const checked = await mapsManager.readGameMap(key);
        const edited = await mapsManager.getOrLoadGameMap(key);
        expect(checked.getWam()?.areas).toMatchObject([area]);
        expect(edited.getWam()?.areas).toEqual(checked.getWam()?.areas);
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
    });

    it("orders an editor metadata change behind a URL refresh on the same cache file", async () => {
        const wam = (await mapsManager.getOrLoadGameMap(key)).getWam();
        if (!wam) throw new Error("Missing WAM");
        stored = JSON.stringify({ version: WAMVersionHash, maps: {} });
        let release!: () => void;
        const blocked = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce(async (_path, body) => {
            await blocked;
            stored = body;
        });
        // With USE_DOMAIN_NAME_IN_PATH off, both hosts address the very same __cache.json.
        const refresh = mapsManager.mapListService.updateWAMFileInCache("storage.local", key, { ...wam });
        await vi.advanceTimersByTimeAsync(0);
        await mapsManager.executeCommand(key, "localhost", new UpdateWAMMetadataCommand(wam, { name: "Latest" }));
        await vi.advanceTimersByTimeAsync(0);
        release();
        await refresh;
        await mapsManager.mapListService.drain();
        expect(JSON.parse(stored)).toMatchObject({ maps: { [key]: { metadata: { name: "Latest" } } } });
    });

    it("retries an unsuccessful autosave past the idle cutoff without another edit", async () => {
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("S3 unavailable"));
        await edit();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(stored).toBe(initial);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(JSON.parse(stored)).toMatchObject({ entities: { chair } });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fileSystem.writeStringAsFile).toHaveBeenCalledTimes(2);
    });

    it("does not run two saves of one map concurrently", async () => {
        let release!: () => void;
        const writing = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce(async (_path, body) => {
            await writing;
            stored = body;
        });
        await edit();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(fileSystem.writeStringAsFile).toHaveBeenCalledTimes(1);
        release();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(JSON.parse(stored)).toMatchObject({ entities: { chair } });
    });

    it("waits behind an edit and never revives a map evicted by a replacement", async () => {
        await edit();
        const replacement = JSON.stringify({ ...JSON.parse(initial), mapUrl: "new.tmj" });
        const upload = editionLocks.waitForLock(key, async () => {
            await Promise.resolve();
            stored = replacement;
            mapsManager.clearAfterUpload(key);
        });
        await Promise.all([upload, mapsManager.flushLoadedMaps()]);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
        expect(stored).toBe(replacement);
    });

    it("uses the raw file for a URL switch until there is an unsaved edit", async () => {
        stored = JSON.stringify({ ...JSON.parse(initial), extra: "keep" });
        await mapsManager.getOrLoadGameMap(key);
        expect(mapsManager.getUnsavedWam(key)).toBeUndefined();
        await edit();
        expect(mapsManager.getUnsavedWam(key)?.entities.chair).toEqual(chair);
        await mapsManager.flushLoadedMaps();
        expect(mapsManager.getUnsavedWam(key)).toBeUndefined();
    });

    it("keeps unsaved edits when a file reads as removed after a lost reply", async () => {
        await edit();
        // A store that answers "refused" for a missing file cannot tell the two apart.
        vi.spyOn(fileSystem, "isFile").mockImplementation((_key: string, inferred?: () => void) => {
            inferred?.();
            return Promise.resolve(false);
        });
        await mapsManager.recheckRemoval(key);
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect(fileSystem.writeStringAsFileIfAbsent).toHaveBeenCalledWith(
            expect.stringMatching(/map\.wam\.unsaved-[0-9a-f]{64}\.bak$/),
            expect.stringContaining('"chair"')
        );
    });

    it("keeps no copy when a lost delete is known to have removed the file", async () => {
        await edit();
        vi.spyOn(fileSystem, "isFile").mockResolvedValue(false);
        await mapsManager.recheckRemoval(key);
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect(fileSystem.writeStringAsFileIfAbsent).not.toHaveBeenCalled();
    });

    it("does not write a stale clean copy over a file updated elsewhere", async () => {
        await mapsManager.getOrLoadGameMap(key);
        stored = "updated elsewhere";
        await mapsManager.flushLoadedMaps();
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
    });

    it.each(["replacement", "lost reply"])("checks the durable version on a retry after a %s", async (cause) => {
        vi.mocked(fileSystem.readFileAsString).mockImplementation((_name, version) => {
            if (version) version.etag = stored === initial ? "before" : "after";
            return Promise.resolve(stored);
        });
        await edit();
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((_name, body, version) => {
            expect(version?.etag).toBe("before");
            stored = cause === "replacement" ? "replaced by a peer" : body;
            return Promise.reject(new Error("lost response"));
        });
        await expect(mapsManager.saveMapNow(key)).rejects.toThrow("lost response");
        if (cause === "replacement") {
            expect(() => mapsManager.getUnsavedWam(key, stored)).toThrow("Map replaced");
            await expect(mapsManager.saveMapNow(key)).rejects.toThrow("Map replaced");
            expect(stored).toBe("replaced by a peer");
        } else {
            await mapsManager.flushLoadedMaps();
            expect(mapsManager.getUnsavedWam(key)).toBeUndefined();
            expect(JSON.parse(stored)).toMatchObject({ entities: { chair } });
        }
        expect(fileSystem.writeStringAsFile).toHaveBeenCalledOnce();
    });

    it("keeps edits made after a PATCH when the notification arrives late", async () => {
        await edit();
        await mapsManager.clearAfterUploadNotification(key);
        await mapsManager.flushLoadedMaps();
        expect(JSON.parse(stored)).toMatchObject({ entities: { chair } });
    });

    it("saves again after a failed save that no autosave was running for", async () => {
        const map = await mapsManager.getOrLoadGameMap(key);
        const wam = map.getWam();
        if (!wam) throw new Error("Missing WAM");
        // As a whole-upload deletion does: change the copy in memory and save it, without an editor command.
        wam.entities.chair = chair;
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("disk full"));
        await expect(mapsManager.saveMapNow(key)).rejects.toThrow("disk full");
        await expect(mapsManager.confirmWithStore(key)).resolves.toBeUndefined();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(JSON.parse(stored)).toMatchObject({ entities: { chair } });
    });

    /* eslint-disable no-await-in-loop -- each case reuses the same files */
    it.each([
        ["a long name", "a".repeat(200), "a".repeat(174)],
        ["a long name in another script", "\u0645".repeat(120), "\u0645".repeat(87)],
        ["a dot at the cut", "a".repeat(173) + "." + "b".repeat(40), "a".repeat(173)],
    ])("keeps a copy the disk can hold for a room with %s", async (_case, stem, short) => {
        const copies: string[] = [];
        for (const room of [`universe/world/${stem}.wam`, `universe/world/${stem}2.wam`]) {
            stored = initial;
            const map = await mapsManager.getOrLoadGameMap(room);
            const wam = map.getWam();
            if (!wam) throw new Error("Missing WAM");
            wam.entities.chair = chair;
            stored = JSON.stringify({ ...JSON.parse(initial), mapUrl: "new.tmj" });
            await mapsManager.clearAfterUploadNotification(room);
            copies.push(vi.mocked(fileSystem.writeStringAsFileIfAbsent).mock.lastCall?.[0] ?? "");
        }
        for (const copy of copies) {
            const name = copy.slice("universe/world/".length);
            expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
            expect(name.startsWith(short + ".wam.unsaved-")).toBe(true);
            expect(copy).not.toContain("..");
            expect(copy).toMatch(RECOVERY_COPY);
        }
        // Both names are cut to the same start and hold the same content, yet neither room's copy takes the other's.
        expect(copies[0]).not.toBe(copies[1]);
    });
    /* eslint-enable no-await-in-loop */

    it("evicts an old copy when another instance actually replaced its file", async () => {
        await edit();
        stored = JSON.stringify({ ...JSON.parse(initial), mapUrl: "new.tmj" });
        await mapsManager.clearAfterUploadNotification(key);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(mapsManager.getGameMap(key)).toBeUndefined();
        expect(fileSystem.writeStringAsFile).not.toHaveBeenCalled();
        // The edit is not in the new file, so it is kept beside it.
        expect(fileSystem.writeStringAsFileIfAbsent).toHaveBeenCalledWith(
            expect.stringMatching(/map\.wam\.unsaved-[0-9a-f]{64}\.bak$/),
            expect.stringContaining('"chair"')
        );
    });

    it("does not take another file under a recovery copy's name for the copy", async () => {
        await edit();
        stored = JSON.stringify({ ...JSON.parse(initial), mapUrl: "new.tmj" });
        vi.mocked(fileSystem.writeStringAsFileIfAbsent).mockResolvedValue(false);
        // The first read is of the replaced room file; the second is of what sits under the copy's name.
        vi.mocked(fileSystem.readFileAsString).mockImplementation((path) =>
            Promise.resolve(path.endsWith(".bak") ? "other content" : stored)
        );
        await expect(mapsManager.clearAfterUploadNotification(key)).rejects.toThrow("Another file is under");
        // The edit is in no file yet, so the room stays loaded.
        expect(mapsManager.getGameMap(key)).toBeDefined();
        vi.mocked(fileSystem.writeStringAsFileIfAbsent).mockResolvedValue(true);
    });

    it("refuses edits once the last save of a shutdown has started", async () => {
        await mapsManager.getOrLoadGameMap(key);
        mapsManager.closeEdits();
        try {
            await expect(edit()).rejects.toThrow("restarting");
        } finally {
            (mapsManager as unknown as { closed: boolean }).closed = false;
        }
    });
});
