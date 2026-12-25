import { describe, expect, it } from "vitest";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import type { AreaData } from "@workadventure/map-editor";
import { drawnLayers, entranceOf, mapSizeOf, tilesetOf, tilesIn, viewAround } from "./RoomMapView";

const COLUMNS = 40;
const ROWS = 30;

function tileLayer(name: string, more: Record<string, unknown> = {}) {
    return {
        type: "tilelayer",
        name,
        width: COLUMNS,
        height: ROWS,
        visible: true,
        opacity: 1,
        data: new Array(COLUMNS * ROWS).fill(1),
        ...more,
    };
}

function mapWith(layers: unknown[]): ITiledMap {
    return {
        width: COLUMNS,
        height: ROWS,
        tilewidth: 32,
        tileheight: 32,
        tilesets: [],
        layers,
    } as unknown as ITiledMap;
}

const avatars = { type: "objectgroup", name: "floorLayer", visible: true, objects: [] };

describe("what a room's picture shows of its map", () => {
    it("draws the visible tiles in order, split where the avatars walk", () => {
        const { below, above } = drawnLayers(
            mapWith([
                tileLayer("floor"),
                tileLayer("collisions", { visible: false }),
                { type: "group", name: "walls", visible: true, opacity: 0.5, offsetx: 8, layers: [tileLayer("wall")] },
                avatars,
                tileLayer("roof", { opacity: 0.8 }),
            ])
        );
        expect(below.map((layer) => [layer.opacity, layer.offsetX])).toEqual([
            [1, 0],
            [0.5, 8],
        ]);
        expect(above.map((layer) => layer.opacity)).toEqual([0.8]);
    });

    it("reads tiles packed in a text", () => {
        const bytes = new Uint8Array(new Uint32Array([5, 0x80000007]).buffer);
        const data = btoa(String.fromCharCode(...bytes));
        const { below } = drawnLayers(mapWith([tileLayer("floor", { data, encoding: "base64" })]));
        expect(below[0].tiles).toEqual([5, 0x80000007]);
    });

    it("looks around the start area, then the start zone or tiles of the map, then its middle", () => {
        const start = { type: "start", id: "1", isDefault: true };
        const area = { x: 100, y: 200, width: 64, height: 32, properties: [start] } as unknown as AreaData;
        const zone = {
            type: "objectgroup",
            name: "areas",
            objects: [{ name: "start", x: 0, y: 0, width: 20, height: 40 }],
        };
        const startTiles = tileLayer("start", {
            data: Array.from({ length: COLUMNS * ROWS }, (_, i) => (i === COLUMNS * 2 + 3 ? 1 : 0)),
        });

        expect(entranceOf(mapWith([zone]), [area])).toEqual({ x: 132, y: 216 });
        expect(entranceOf(mapWith([zone]), [])).toEqual({ x: 10, y: 20 });
        expect(entranceOf(mapWith([startTiles]), [])).toEqual({ x: 3.5 * 32, y: 2.5 * 32 });
        expect(entranceOf(mapWith([]), [])).toEqual({ x: 640, y: 480 });
    });

    it("never looks past the map's edges, and fills the picture with a small map", () => {
        const size = mapSizeOf(mapWith([]));
        expect(viewAround({ x: 0, y: 960 }, size, 832, 16 / 9)).toEqual({ x: 0, y: 492, width: 832, height: 468 });
        expect(viewAround({ x: 640, y: 480 }, size, 832, 16 / 9)).toEqual({ x: 224, y: 246, width: 832, height: 468 });

        const small = viewAround({ x: 10, y: 10 }, { width: 320, height: 320 }, 832, 16 / 9);
        expect(small).toEqual({ x: 0, y: 0, width: 320, height: 180 });
    });

    it("places the tiles of the picture, with the ways they are turned", () => {
        const tiles = new Array(COLUMNS * ROWS).fill(0);
        tiles[COLUMNS * 10 + 10] = (0x80000000 | 0x20000000 | 42) >>> 0;
        tiles[0] = 9;
        const layer = { tiles, columns: COLUMNS, opacity: 1, offsetX: 0, offsetY: 0 };
        const placed = tilesIn(layer, { width: 32, height: 32 }, { x: 300, y: 300, width: 100, height: 100 });
        expect(placed).toEqual([{ id: 42, mirrored: true, flipped: false, turned: true, x: 320, y: 320 }]);
    });

    it("finds the tileset a tile comes from", () => {
        const tilesets = [{ firstgid: 1 }, { firstgid: 101 }, { firstgid: 201 }];
        expect(tilesetOf(tilesets, 100)).toBe(tilesets[0]);
        expect(tilesetOf(tilesets, 101)).toBe(tilesets[1]);
        expect(tilesetOf(tilesets, 999)).toBe(tilesets[2]);
        expect(tilesetOf([], 1)).toBeUndefined();
    });
});
