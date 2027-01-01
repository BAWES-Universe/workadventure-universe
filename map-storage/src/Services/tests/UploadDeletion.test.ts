import { describe, it, vi, expect, beforeEach } from "vitest";
import { GameMap } from "@workadventure/map-editor";
import type { WAMFileFormat } from "@workadventure/map-editor";

const { reloaded, maps, saved, failSaveFor, onSave, queued, collection, files, removedElsewhere } = vi.hoisted(() => ({
    files: ["lounge/map.wam", "attic/map.wam", "empty/map.wam"],
    removedElsewhere: new Map<string, Error>(),
    maps: new Map<string, unknown>(),
    // What a room that left memory is read as.
    reloaded: new Map<string, unknown>(),
    saved: [] as string[],
    failSaveFor: new Set<string>(),
    onSave: new Map<string, () => void>(),
    queued: [] as { key: string; id: string; message: unknown }[],
    collection: { failDelete: false, deleted: [] as string[][] },
}));

vi.mock("../../MapsManager", () => ({
    mapsManager: {
        readGameMap: (key: string) => {
            const gone = removedElsewhere.get(key);
            if (gone) return Promise.reject(gone);
            return maps.has(key) ? Promise.resolve(maps.get(key)) : Promise.reject(new Error(`No map ${key}`));
        },
        getOrLoadGameMap: (key: string) =>
            maps.has(key) ? Promise.resolve(maps.get(key)) : Promise.reject(new Error(`No map ${key}`)),
        getGameMap: (key: string) => maps.get(key),
        getLoadedMaps: () => [...maps.keys()],
        // The mock has one copy of each room: what its file has is what the editor holds.
        readStoredGameMap: (key: string) => {
            const gone = removedElsewhere.get(key);
            return gone ? Promise.reject(gone) : Promise.resolve(maps.get(key));
        },
        loadLatest: (key: string) => {
            if (!maps.has(key) && reloaded.has(key)) maps.set(key, reloaded.get(key));
            return Promise.resolve();
        },
        saveMapNow: (key: string) => {
            if (failSaveFor.has(key)) return Promise.reject(new Error(`Could not write ${key}`));
            saved.push(key);
            onSave.get(key)?.();
            return Promise.resolve();
        },
        addCommandToQueue: (key: string, message: { id: string }) => queued.push({ key, id: message.id, message }),
    },
}));
vi.mock("../../fileSystem", () => ({
    fileSystem: { listFiles: () => Promise.resolve([...files]) },
}));

import { FileNotFoundError } from "../../Upload/FileNotFoundError";
import { deleteUploadEverywhere } from "../UploadDeletion";
import { countCopiesByRoom, hasCopyOutsideUserRights } from "../CustomEntityCopies";
import { editionLocks } from "../EditionLocks";

const OFFICE = "host/universe/world/office/map.wam";
const LOUNGE = "host/universe/world/lounge/map.wam";
const ATTIC = "host/universe/world/attic/map.wam";
const EMPTY = "host/universe/world/empty/map.wam";

function makeMap(copies: Record<string, string>): GameMap {
    const entities: Record<string, unknown> = {};
    for (const [id, prefab] of Object.entries(copies)) {
        entities[id] = { x: 1, y: 1, prefabRef: { id: prefab, collectionName: "custom entities" }, properties: [] };
    }
    return new GameMap(
        { layers: [], tilesets: [], width: 10, height: 10, tilewidth: 32, tileheight: 32 } as never,
        {
            version: "1.0.0",
            mapUrl: "./map.tmj",
            areas: [],
            entities,
            entityCollections: [],
        } as unknown as WAMFileFormat
    );
}

const uploads = {
    deleteEntities: (ids: string[]) => {
        if (collection.failDelete) return Promise.reject(new Error("Could not write the collection"));
        collection.deleted.push(ids);
        return Promise.resolve();
    },
};
const message = { id: "bookcase", wholeUpload: true, pictureIds: [] };
const checkRights = vi.fn(() => Promise.resolve());
const run = () =>
    deleteUploadEverywhere({
        mapKey: OFFICE,
        universeWorldPath: "universe/world",
        pictureIds: ["bookcase", "bookcase-red"],
        commandId: "command",
        message,
        uploads: uploads as never,
        checkRights,
    });
const copiesIn = (key: string) => Object.keys((maps.get(key) as GameMap).getWam()?.entities ?? {});

describe("deleting an upload everywhere (#1690)", () => {
    beforeEach(() => {
        maps.clear();
        reloaded.clear();
        saved.length = 0;
        failSaveFor.clear();
        onSave.clear();
        removedElsewhere.clear();
        files.splice(3);
        queued.length = 0;
        collection.failDelete = false;
        collection.deleted.length = 0;
        checkRights.mockReset();
        checkRights.mockResolvedValue(undefined);
        maps.set(OFFICE, makeMap({ a: "bookcase", chair: "chair" }));
        maps.set(LOUNGE, makeMap({ b: "bookcase", c: "bookcase-red", d: "chair" }));
        maps.set(ATTIC, makeMap({ e: "chair" }));
        maps.set(EMPTY, makeMap({}));
    });

    it("counts the copies room by room, all pictures together, leaving out rooms with none", async () => {
        const rooms = await countCopiesByRoom(OFFICE, "universe/world", ["bookcase", "bookcase-red"], (key) =>
            Promise.resolve(maps.get(key) as GameMap)
        );
        expect(rooms.map((room) => [room.pathInWorld, room.count])).toEqual([
            ["office/map.wam", 1],
            ["lounge/map.wam", 2],
        ]);
    });

    // As a save does when it merges another writer's file into the editor copy.
    const placeInLounge = (id: string) =>
        (maps.get(LOUNGE) as GameMap).getGameMapEntities()?.addEntity(id, {
            x: 2,
            y: 2,
            prefabRef: { id: "bookcase", collectionName: "custom entities" },
            properties: [],
        });

    it("takes out a copy that another writer placed while the room was being saved", async () => {
        onSave.set(LOUNGE, () => {
            onSave.delete(LOUNGE);
            placeInLounge("peer");
        });

        await run();

        expect(copiesIn(LOUNGE)).toEqual(["d"]);
        expect(saved.filter((key) => key === LOUNGE)).toHaveLength(2);
        expect(collection.deleted).toHaveLength(1);
    });

    it("also takes a copy placed meanwhile in a room that held none", async () => {
        onSave.set(LOUNGE, () => {
            onSave.delete(LOUNGE);
            (maps.get(ATTIC) as GameMap).getGameMapEntities()?.addEntity("late", {
                x: 2,
                y: 2,
                prefabRef: { id: "bookcase-red", collectionName: "custom entities" },
                properties: [],
            });
        });

        await run();

        expect(copiesIn(ATTIC)).toEqual(["e"]);
        expect(saved).toContain(ATTIC);
        expect(queued.map((command) => command.key)).toContain(ATTIC);
    });

    it("asks again who may delete before taking out a copy placed meanwhile", async () => {
        onSave.set(LOUNGE, () => {
            onSave.delete(LOUNGE);
            placeInLounge("peer");
            checkRights.mockRejectedValue(new Error("a copy sits where you cannot edit"));
        });

        await expect(run()).rejects.toThrow("cannot edit");

        expect(collection.deleted).toEqual([]);
        expect(copiesIn(LOUNGE).sort()).toEqual(["b", "c", "d", "peer"]);
    });

    it("goes on when a room without a copy is removed meanwhile", async () => {
        onSave.set(LOUNGE, () => removedElsewhere.set(ATTIC, new FileNotFoundError("gone")));

        await run();

        expect(collection.deleted).toHaveLength(1);
    });

    it("counts, checks and deletes past a room removed after it was listed", async () => {
        removedElsewhere.set(ATTIC, new FileNotFoundError("gone"));
        const read = async (key: string) => {
            const gone = removedElsewhere.get(key);
            if (gone) throw gone;
            return Promise.resolve(maps.get(key) as GameMap);
        };

        await expect(countCopiesByRoom(OFFICE, "universe/world", ["bookcase"], read)).resolves.toHaveLength(2);
        const user = { tags: ["admin"], uuid: "admin" };
        await expect(hasCopyOutsideUserRights(OFFICE, "universe/world", "chair", user, read)).resolves.toBeDefined();
        await run();

        expect(collection.deleted).toHaveLength(1);
    });

    it("changes a room made while the other locks were awaited only under its own lock", async () => {
        const NEW = "host/universe/world/new/map.wam";
        const releases = new Map<string, () => void>();
        const hold = (key: string) =>
            editionLocks.waitForLock(key, () => {
                const released = new Promise<void>((resolve) => {
                    releases.set(key, resolve);
                });
                return released;
            });
        const tick = () =>
            new Promise<void>((resolve) => {
                setImmediate(resolve);
            });
        const lounge = hold(LOUNGE);
        const made = hold(NEW);

        const running = run();
        await tick();
        maps.set(NEW, makeMap({ z: "bookcase" }));
        files.push("new/map.wam");
        releases.get(LOUNGE)?.();
        await lounge;
        await vi.waitFor(() => expect(saved).toContain(LOUNGE));
        await tick();

        const whileHeld = copiesIn(NEW);
        releases.get(NEW)?.();
        await Promise.all([made, running]);
        expect(whileHeld).toEqual(["z"]);
        expect(copiesIn(NEW)).toEqual([]);
    });

    it("takes the copy out of a room made while the delete ran", async () => {
        const NEW = "host/universe/world/new/map.wam";
        onSave.set(LOUNGE, () => {
            onSave.delete(LOUNGE);
            maps.set(NEW, makeMap({ z: "bookcase" }));
            files.push("new/map.wam");
        });

        await run();

        expect(copiesIn(NEW)).toEqual([]);
        expect(saved).toContain(NEW);
        expect(queued.map((command) => command.key)).toContain(NEW);
    });

    it("keeps a room found late locked until the delete is undone, so a replacement cannot take its copies", async () => {
        const NEW = "host/universe/world/new/map.wam";
        const order: string[] = [];
        let replacement: Promise<void> | undefined;
        onSave.set(LOUNGE, () => {
            onSave.delete(LOUNGE);
            maps.set(NEW, makeMap({ z: "bookcase" }));
            files.push("new/map.wam");
        });
        // A PATCH of that room arrives after its copy was taken out, and before the delete fails.
        onSave.set(NEW, () => {
            onSave.delete(NEW);
            replacement = editionLocks.waitForLock(NEW, () => {
                order.push(`replaced with ${copiesIn(NEW).join()} put back`);
                maps.set(NEW, makeMap({ theirs: "chair" }));
                return Promise.resolve();
            });
        });
        const slow = {
            deleteEntities: () =>
                new Promise<void>((_resolve, reject) => {
                    setTimeout(() => reject(new Error("Could not write the collection")), 20);
                }),
        };

        await expect(
            deleteUploadEverywhere({
                mapKey: OFFICE,
                universeWorldPath: "universe/world",
                pictureIds: ["bookcase"],
                commandId: "command",
                message,
                uploads: slow as never,
                checkRights,
            })
        ).rejects.toThrow("collection");
        await replacement;

        expect(order).toEqual(["replaced with z put back"]);
        expect(copiesIn(NEW)).toEqual(["theirs"]);
    });

    it("reads a room that left memory again before putting its copies back", async () => {
        const lounge = maps.get(LOUNGE);
        collection.failDelete = true;
        onSave.set(LOUNGE, () => {
            onSave.delete(LOUNGE);
            maps.delete(LOUNGE);
        });
        reloaded.set(LOUNGE, lounge);

        await expect(run()).rejects.toThrow("collection");

        expect(copiesIn(LOUNGE).sort()).toEqual(["b", "c", "d"]);
    });

    it("keeps the upload, and every copy, when copies keep appearing in a room", async () => {
        let placed = 0;
        onSave.set(LOUNGE, () => placeInLounge(`peer${placed++}`));

        await expect(run()).rejects.toThrow("Copies keep appearing");

        expect(collection.deleted).toEqual([]);
        expect(copiesIn(LOUNGE)).toEqual(expect.arrayContaining(["b", "c", "d", "peer0", "peer1", "peer2"]));
    });

    it("takes every copy out of every room, saves those rooms, then removes the upload", async () => {
        const others = await run();

        expect(copiesIn(OFFICE)).toEqual(["chair"]);
        expect(copiesIn(LOUNGE)).toEqual(["d"]);
        expect(copiesIn(ATTIC)).toEqual(["e"]);
        expect(saved.sort()).toEqual([LOUNGE, OFFICE].sort());
        expect(collection.deleted).toEqual([["bookcase", "bookcase-red"]]);
        // The people in every other room of the world are told, not only those whose room held a copy
        expect(others.sort()).toEqual(["attic/map.wam", "empty/map.wam", "lounge/map.wam"]);
        expect(queued.map((entry) => entry.key).sort()).toEqual([ATTIC, EMPTY, LOUNGE].sort());
    });

    it("waits for an edit that is running in another room, and holds that room until it is done", async () => {
        const order: string[] = [];
        let finishEdit: () => void = () => undefined;
        const edit = editionLocks.waitForLock(
            LOUNGE,
            () =>
                new Promise<void>((resolve) => {
                    finishEdit = () => {
                        order.push("edit done");
                        resolve();
                    };
                })
        );
        const deleting = run().then(() => order.push("delete done"));
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(copiesIn(LOUNGE).sort()).toEqual(["b", "c", "d"]);
        finishEdit();
        await Promise.all([edit, deleting]);
        expect(order).toEqual(["edit done", "delete done"]);
        expect(copiesIn(LOUNGE)).toEqual(["d"]);
    });

    it("asks again whether this person may delete once the other rooms are locked, and refuses if a copy appeared where they can't edit", async () => {
        // The first check passed. While the delete waits for the lock of the attic, an edit there puts a copy down.
        let finishEdit: () => void = () => undefined;
        const edit = editionLocks.waitForLock(
            ATTIC,
            () =>
                new Promise<void>((resolve) => {
                    finishEdit = () => {
                        (maps.get(ATTIC) as GameMap).getGameMapEntities()?.addEntity("late", {
                            x: 1,
                            y: 1,
                            prefabRef: { id: "bookcase", collectionName: "custom entities" },
                            properties: [],
                        });
                        resolve();
                    };
                })
        );
        checkRights.mockImplementation(() =>
            Object.keys((maps.get(ATTIC) as GameMap).getWam()?.entities ?? {}).includes("late")
                ? Promise.reject(new Error("User uploader is not allowed to delete the object bookcase"))
                : Promise.resolve()
        );
        const deleting = run();
        const refused = expect(deleting).rejects.toThrow("not allowed to delete");
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(checkRights).not.toHaveBeenCalled();
        finishEdit();
        await Promise.all([edit, refused]);

        expect(checkRights).toHaveBeenCalledTimes(1);
        // Nothing was removed or saved anywhere, and the copy that appeared is still there
        expect(copiesIn(ATTIC).sort()).toEqual(["e", "late"]);
        expect(copiesIn(OFFICE).sort()).toEqual(["a", "chair"]);
        expect(copiesIn(LOUNGE).sort()).toEqual(["b", "c", "d"]);
        expect(saved).toEqual([]);
        expect(collection.deleted).toEqual([]);
        expect(queued).toEqual([]);
    });

    it("deletes nothing when a room can't be read", async () => {
        maps.delete(LOUNGE);
        await expect(run()).rejects.toThrow();
        expect(copiesIn(OFFICE).sort()).toEqual(["a", "chair"]);
        expect(saved).toEqual([]);
        expect(collection.deleted).toEqual([]);
        expect(queued).toEqual([]);
    });

    it("puts every copy back when a room can't be saved", async () => {
        failSaveFor.add(LOUNGE);
        await expect(run()).rejects.toThrow("Could not write");
        expect(copiesIn(OFFICE).sort()).toEqual(["a", "chair"]);
        expect(copiesIn(LOUNGE).sort()).toEqual(["b", "c", "d"]);
        expect(collection.deleted).toEqual([]);
        expect(queued).toEqual([]);
    });

    it("puts every copy back, in memory and in the files, when the upload can't be removed", async () => {
        collection.failDelete = true;
        await expect(run()).rejects.toThrow("collection");
        expect(copiesIn(OFFICE).sort()).toEqual(["a", "chair"]);
        expect(copiesIn(LOUNGE).sort()).toEqual(["b", "c", "d"]);
        // Saved with the change, then saved again without it
        expect(saved.filter((key) => key === LOUNGE)).toHaveLength(2);
        expect(queued).toEqual([]);
    });
});
