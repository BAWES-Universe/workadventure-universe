import { describe, expect, it, vi } from "vitest";
import { GameMap } from "@workadventure/map-editor";
import type { WAMFileFormat } from "@workadventure/map-editor";

const { pictures } = vi.hoisted(() => ({ pictures: vi.fn() }));
vi.mock("../CustomEntityCollectionService", () => ({
    CustomEntityCollectionService: class {
        listPictures = pictures;
    },
}));
vi.mock("../../fileSystem", () => ({
    fileSystem: { listFiles: () => Promise.resolve(["lobby/map.wam", "lounge/map.wam"]) },
}));

import { listWorldUploads } from "../WorldUploads";

const prefab = (id: string, ownerId: string, variantOf?: string) => ({
    id,
    name: id,
    tags: ["Furniture"],
    imagePath: `${id}.png`,
    direction: "Down",
    color: "",
    ownerId,
    ownerName: ownerId,
    ...(variantOf ? { variantOf } : {}),
});

const copy = (prefabId: string, x: number, collectionName = "custom entities") => ({
    x,
    y: 10,
    prefabRef: { id: prefabId, collectionName },
    properties: [],
});

// A desk owned by "omar" on the left of the lobby
function room(entities: Record<string, unknown>): GameMap {
    const wam = {
        version: "1.0.0",
        mapUrl: "./map.tmj",
        areas: [
            {
                id: "desk",
                name: "Desk",
                x: 0,
                y: 0,
                width: 100,
                height: 100,
                visible: true,
                properties: [
                    {
                        id: "p",
                        type: "personalAreaPropertyData",
                        accessClaimMode: "static",
                        allowedTags: [],
                        ownerId: "omar",
                    },
                ],
            },
        ],
        entities,
        entityCollections: [],
    } as unknown as WAMFileFormat;
    return new GameMap(
        { layers: [], tilesets: [], width: 10, height: 10, tilewidth: 32, tileheight: 32 } as never,
        wam
    );
}

const maps: Record<string, GameMap> = {
    "host/u/w/lobby/map.wam": room({
        a: copy("shelf", 10),
        b: copy("shelf-left", 20),
        c: copy("gate", 500),
        d: copy("shelf", 30, "Office"),
    }),
    "host/u/w/lounge/map.wam": room({ e: copy("shelf", 40) }),
};

const list = (uuid: string, canEdit: boolean) =>
    listWorldUploads(
        {
            mapKey: "host/u/w/lobby/map.wam",
            universeWorldPath: "u/w",
            hostname: "host",
            loadGameMap: (key) => Promise.resolve(maps[key]),
        },
        { uuid, name: uuid, tags: [], canEdit }
    );

describe("listWorldUploads", () => {
    pictures.mockResolvedValue([
        prefab("shelf-left", "omar", "shelf"),
        prefab("shelf", "omar"),
        prefab("gate", "omar"),
        prefab("poster", "lina"),
    ]);

    it("shows a map editor every upload once, with the copies of all its pictures per room", async () => {
        const uploads = await list("editor", true);
        expect(uploads.map((upload) => upload.id)).toEqual(["shelf", "gate", "poster"]);
        expect(uploads[0].pictures.map((picture) => picture.id)).toEqual(["shelf", "shelf-left"]);
        expect(uploads[0].places).toEqual([
            { pathInWorld: "lobby/map.wam", count: 2 },
            { pathInWorld: "lounge/map.wam", count: 1 },
        ]);
        expect(uploads[2].places).toEqual([]);
    });

    it("shows anyone else only their own, and no places once a copy is where they can't edit", async () => {
        const uploads = await list("omar", false);
        expect(uploads.map((upload) => upload.id)).toEqual(["shelf", "gate"]);
        // The lounge has the same desk, so every copy of the shelf is where omar may edit; the gate stands outside it
        expect(uploads[0].places).toHaveLength(2);
        expect(uploads[1].places).toBeNull();
        expect(await list("someone", false)).toEqual([]);
    });
});
