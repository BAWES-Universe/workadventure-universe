// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";

import { forgetRoomMapPictures, mayRead, pictureCrop, roomMapPicture, sceneScale, tilesIn } from "../roomMapPicture";

const layer = (name: string, data: number[] | string, more: object = {}) => ({
    type: "tilelayer",
    name,
    data,
    width: 100,
    height: 50,
    opacity: 1,
    visible: true,
    ...more,
});
const cells = (at: Record<number, number>) => Array.from({ length: 5000 }, (_, index) => at[index] ?? 0);
const map = (layers: object[], more: object = {}) =>
    ({
        width: 100,
        height: 50,
        tilewidth: 32,
        tileheight: 32,
        layers,
        tilesets: [
            { firstgid: 1, image: "a.png", columns: 4, tilewidth: 32, tileheight: 32 },
            { firstgid: 101, image: "tall.png", imagewidth: 64, tilewidth: 32, tileheight: 64 },
        ],
        ...more,
    } as unknown as ITiledMap);
const area = (x: number, y: number, property: object) => ({ x, y, width: 64, height: 64, properties: [property] });
const wam = (areas: object[]) => ({ areas } as unknown as Parameters<typeof pictureCrop>[1]);
const everything = { x: 0, y: 0, width: 3200, height: 1600 };

describe("the part of the map a picture shows", () => {
    it("is around the room's own arrival area", () => {
        const crop = pictureCrop(
            map([]),
            wam([area(0, 0, { id: "a", type: "start" }), area(1568, 768, { id: "b", type: "start", isDefault: true })])
        );
        expect(crop && [crop.x + crop.width / 2, crop.y + crop.height / 2].map(Math.round)).toEqual([1600, 801]);
        expect(crop?.width).toBe(26 * 32);
    });

    it("is around the map's start layer when the room names no area", () => {
        const start = layer("start", cells({ [20 * 100 + 50]: 1 }));
        const crop = pictureCrop(map([{ type: "group", name: "floor", layers: [start] }]), wam([]));
        expect(crop && crop.x + crop.width / 2).toBe(50.5 * 32);
    });

    it("never passes the map's edges, on a large map or one smaller than the picture", () => {
        const corner = pictureCrop(map([layer("start", cells({ 0: 1 }))]), undefined);
        expect(corner).toMatchObject({ x: 0, y: 0 });
        const small = pictureCrop(map([], { width: 10, height: 10 }), undefined);
        expect(small).toMatchObject({ x: 0, width: 320, height: 137 });
        expect(pictureCrop(map([], { width: 0 }), undefined)).toBeUndefined();
    });
});

describe("the size a map is drawn at", () => {
    it("is its own, but never huge", () => {
        expect(sceneScale({ width: 832, height: 357 })).toBe(1);
        const crop = pictureCrop(map([], { width: 1, height: 1, tilewidth: 8192, tileheight: 8192 }), undefined);
        expect(crop && crop.width * sceneScale(crop)).toBe(2048);
    });
});

describe("the tiles a picture draws", () => {
    it("puts the layers over the floor layer above the objects, and leaves out hidden ones", () => {
        const { below, above } = tilesIn(
            map([
                layer("floor", cells({ 0: 1 })),
                layer("hidden", cells({ 0: 2 }), { visible: false }),
                { type: "objectgroup", name: "floorLayer", objects: [] },
                layer("roof", cells({ 0: 3 }), { opacity: 0.5 }),
            ]),
            everything
        );
        expect(below.map((tile) => tile.from.x)).toEqual([0]);
        expect(above.map((tile) => [tile.from.x, tile.opacity])).toEqual([[64, 0.5]]);
    });

    it("reads turned tiles, tall tiles and layers written as text", () => {
        const text = btoa(String.fromCharCode(...[0, 0, 0, 0, 6, 0, 0, 0xa0]));
        const { below } = tilesIn(map([layer("turned", text), layer("tall", cells({ 100: 104 }))]), everything);
        expect(below[0]).toMatchObject({
            x: 32,
            y: 0,
            from: { x: 32, y: 32 },
            flipX: true,
            flipY: false,
            diagonal: true,
        });
        expect(below[1]).toMatchObject({ x: 0, y: 0, from: { x: 32, y: 64, height: 64 } });
    });

    it("leaves out what is outside the picture", () => {
        const { below } = tilesIn(map([layer("floor", cells({ 0: 1, 99: 1 }))]), { ...everything, width: 320 });
        expect(below).toHaveLength(1);
    });
});

describe("reading a room's files", () => {
    const fetched = vi.fn();
    const storageUrl = new URL("https://storage.example");
    beforeEach(() => {
        forgetRoomMapPictures();
        fetched.mockReset();
        vi.stubGlobal("fetch", fetched);
        // Not in the tests' browser
        vi.stubGlobal("AbortSignal", { timeout: () => undefined });
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("reads only this site, the room storage and GitHub Pages", () => {
        const storage = new URL("https://storage.example/map-storage");
        expect(mayRead(`${window.location.origin}/collections/a.json`, storage)).toBe(true);
        expect(mayRead("https://storage.example/a.wam", storage)).toBe(true);
        expect(mayRead("https://maker.github.io/map.tmj", undefined)).toBe(true);
        expect(mayRead("https://maker.example/map.tmj", storage)).toBe(false);
        expect(mayRead("https://evilgithub.io/map.tmj", storage)).toBe(false);
        expect(mayRead("https://github.io.maker.example/map.tmj", storage)).toBe(false);
    });

    it("asks a map's own site for nothing, and has no picture then", async () => {
        const saved = {
            version: "2.0.0",
            mapUrl: "https://maker.example/map.tmj",
            entities: {},
            areas: [],
            entityCollections: [],
        };
        fetched.mockResolvedValue(new Response(JSON.stringify(saved)));
        expect(await roomMapPicture("https://storage.example/u/w/r.wam", storageUrl)).toBeUndefined();
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(fetched.mock.calls[0]).toMatchObject([
            "https://storage.example/u/w/r.wam",
            { redirect: "error", credentials: "omit" },
        ]);
        // Kept for a while: a card scrolled past again does not ask again
        await roomMapPicture("https://storage.example/u/w/r.wam", storageUrl);
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it("does not take a room file for the game's own because of its name", async () => {
        expect(await roomMapPicture("https://maker.example/u/w/r.wam", storageUrl)).toBeUndefined();
        expect(await roomMapPicture("https://maker.example/u/w/other.wam", undefined)).toBeUndefined();
        expect(fetched).not.toHaveBeenCalled();
    });

    it("gives back the tilesets it opened when another one does not load", async () => {
        const close = vi.fn();
        vi.stubGlobal("createImageBitmap", () => Promise.resolve({ close }));
        const drawn = map([layer("start", cells({ 0: 1, 1: 101 }))]);
        fetched.mockImplementation((url: string) =>
            Promise.resolve(
                url.endsWith("map.tmj")
                    ? new Response(JSON.stringify(drawn))
                    : new Response("", { status: url.endsWith("a.png") ? 404 : 200 })
            )
        );
        expect(await roomMapPicture("https://maker.github.io/map.tmj", storageUrl)).toBeUndefined();
        expect(close).toHaveBeenCalledTimes(1);
    });

    it("goes on to the next room after one that can't be read", async () => {
        fetched.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("{}", { status: 404 }));
        const [first, second] = await Promise.all([
            roomMapPicture("https://storage.example/u/w/a.wam", storageUrl),
            roomMapPicture("https://storage.example/u/w/b.wam", storageUrl),
        ]);
        expect([first, second]).toEqual([undefined, undefined]);
        expect(fetched).toHaveBeenCalledTimes(2);
    });
});
