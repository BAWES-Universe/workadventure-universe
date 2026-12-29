import { describe, expect, it, vi } from "vitest";
import { mapsManager } from "../MapsManager";
import { deleteUploadEverywhere } from "../Services/UploadDeletion";
import { WebHookService } from "../Services/WebHookService";
import { fileSystem } from "../fileSystem";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
});

const key = "universe/world/room/map.wam";

// The real MapsManager: what a failed delete does to the room in memory is its doing.
describe("an upload delete whose save fails half way, on a store without ETags", () => {
    it("keeps the room in memory and writes it whole again", async () => {
        const wam = {
            version: "1.0.0",
            mapUrl: "map.tmj",
            areas: [],
            entities: { shelf: { x: 10, y: 20, prefabRef: { collectionName: "custom entities", id: "bookcase" } } },
            entityCollections: [],
        };
        let stored = JSON.stringify(wam);
        vi.spyOn(WebHookService.prototype, "callWebHook").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fileSystem, "listFiles").mockResolvedValue(["room/map.wam"]);
        vi.spyOn(fileSystem, "readFileAsString").mockImplementation(() => Promise.resolve(stored));
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockResolvedValue(true);
        const write = vi.spyOn(fileSystem, "writeStringAsFile").mockImplementation((...args) => {
            stored = args[1];
            return Promise.resolve();
        });
        // The disk fills up in the middle of the first write.
        write.mockImplementationOnce((...args) => {
            stored = args[1].slice(0, 20);
            return Promise.reject(new Error("no space left"));
        });
        await mapsManager.getOrLoadGameMap(key);
        const deleteEntities = vi.fn(() => Promise.resolve());

        await expect(
            deleteUploadEverywhere({
                mapKey: key,
                universeWorldPath: "universe/world",
                pictureIds: ["bookcase"],
                commandId: "command",
                message: { id: "bookcase", wholeUpload: true, pictureIds: [] },
                uploads: { deleteEntities } as never,
                checkRights: () => Promise.resolve(),
            })
        ).rejects.toThrow("no space left");

        expect(deleteEntities).not.toHaveBeenCalled();
        expect(mapsManager.getGameMap(key)?.getWam()?.entities.shelf).toBeDefined();
        expect(JSON.parse(stored)).toMatchObject({ entities: { shelf: { x: 10 } } });
        mapsManager.clearAfterUpload(key);
        vi.restoreAllMocks();
    });

    it("takes out a placement not saved yet from a room made while the delete ran", async () => {
        const late = "universe/world/late/map.wam";
        const empty = JSON.stringify({
            version: "1.0.0",
            mapUrl: "map.tmj",
            areas: [],
            entities: {},
            entityCollections: [],
        });
        const files = new Map([
            [key, empty],
            [late, empty],
        ]);
        vi.spyOn(WebHookService.prototype, "callWebHook").mockImplementation(() => undefined);
        // The late room is made after the rooms to lock were listed.
        vi.spyOn(fileSystem, "listFiles")
            .mockResolvedValueOnce(["room/map.wam"])
            .mockResolvedValue(["room/map.wam", "late/map.wam"]);
        vi.spyOn(fileSystem, "readFileAsString").mockImplementation((...args) =>
            Promise.resolve(files.get(args[0]) ?? empty)
        );
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockResolvedValue(true);
        vi.spyOn(fileSystem, "writeStringAsFile").mockImplementation((...args) => {
            files.set(args[0], args[1]);
            return Promise.resolve();
        });
        const map = await mapsManager.getOrLoadGameMap(late);
        map.getGameMapEntities()?.addEntity("shelf", {
            x: 10,
            y: 20,
            prefabRef: { collectionName: "custom entities", id: "bookcase" },
        });
        const deleteEntities = vi.fn(() => Promise.resolve());

        await deleteUploadEverywhere({
            mapKey: key,
            universeWorldPath: "universe/world",
            pictureIds: ["bookcase"],
            commandId: "command",
            message: { id: "bookcase", wholeUpload: true, pictureIds: [] },
            uploads: { deleteEntities } as never,
            checkRights: () => Promise.resolve(),
        });

        expect(deleteEntities).toHaveBeenCalledOnce();
        expect(mapsManager.getGameMap(late)?.getWam()?.entities.shelf).toBeUndefined();
        expect(JSON.parse(files.get(late) ?? "")).toMatchObject({ entities: {} });
        mapsManager.clearAfterUpload(late);
        mapsManager.clearAfterUpload(key);
        vi.restoreAllMocks();
    });
});
