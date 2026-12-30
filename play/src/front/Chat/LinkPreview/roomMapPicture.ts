/**
 * The picture of a room drawn from its own map, for the card of a room that has no preview picture: the part of the
 * map around the place people arrive, as the game draws it, with the objects placed there.
 */
import {
    flattenGroupLayersMap,
    isAreaPropertyActive,
    WAMFileFormat,
    type EntityCollectionRaw,
    type EntityRawPrefab,
} from "@workadventure/map-editor";
import { entitiesFileMigration } from "@workadventure/map-editor/src/Migrations/EntitiesFileMigration";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import type { ITiledMap, ITiledMapLayer, ITiledMapTileset } from "@workadventure/tiled-map-type-guard";
import { customEntityCollectionUrl } from "../../Phaser/Game/MapEditor/customEntityCollectionUrl";

/** Twice the size the card shows it at on a phone, its largest. */
const PICTURE = { width: 644, height: 276 };
/** How much of the map the picture is wide: about what a computer's screen shows around you. */
const TILES_WIDE = 26;
/** The longest side, in pixels, the map is drawn at before it is made the picture's size. */
const SCENE_MOST = 2048;
/** How far outside the picture an object may start and still reach into it. */
const OBJECT_REACH = 512;
/** A file that has not come by now is not coming. */
const WAIT_MS = 20_000;
/** A room that is being built looks different later. */
const PICTURE_KEPT_MS = 10 * 60_000;
/** A map that could not be drawn is tried again, but not each time its card is scrolled past. */
const FAILURE_KEPT_MS = 60_000;
const PICTURES_KEPT = 40;

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}
type Wam = WAMFileFormat;
type TileLayer = Extract<ITiledMapLayer, { type: "tilelayer" }>;
type ImageTileset = Extract<ITiledMapTileset, { image: string }>;

const pictures = new Map<string, { at: number; failed: boolean; picture: Promise<string | undefined> }>();
/** One map at a time: a chat full of room links must not slow the game down. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * The picture for the room file or map at this address, or undefined when it can't be drawn. Never rejects.
 * `storageUrl` is where this game keeps its rooms, as the room it is in knows it.
 */
export function roomMapPicture(mapUrl: string, storageUrl: URL | undefined): Promise<string | undefined> {
    const kept = pictures.get(mapUrl);
    if (kept && Date.now() - kept.at < (kept.failed ? FAILURE_KEPT_MS : PICTURE_KEPT_MS)) return kept.picture;

    const drawn = queue.then(() => drawRoom(mapUrl, storageUrl));
    const entry = {
        at: Date.now(),
        failed: false,
        picture: drawn.catch((error) => {
            console.warn("A room's picture could not be drawn from its map", error);
            entry.failed = true;
            entry.at = Date.now();
            return undefined;
        }),
    };
    queue = entry.picture;
    pictures.delete(mapUrl);
    pictures.set(mapUrl, entry);
    const oldest = pictures.keys().next().value;
    if (pictures.size > PICTURES_KEPT && oldest !== undefined) pictures.delete(oldest);
    return entry.picture;
}

export function forgetRoomMapPictures(): void {
    pictures.clear();
}

/**
 * Whether a file may be read for a picture nobody asked for. A map can live on any site its maker chose, and reading
 * it there would tell that site who has the chat open. So only from where the game already reads: this site, the
 * storage this game keeps its rooms in, and GitHub Pages, where most maps are and whose sites are plain files.
 */
export function mayRead(url: string, storageUrl: URL | undefined): boolean {
    const { origin, protocol, hostname } = new URL(url);
    if (origin === window.location.origin || origin === storageUrl?.origin) return true;
    return protocol === "https:" && hostname.endsWith(".github.io");
}

async function drawRoom(mapUrl: string, storageUrl: URL | undefined): Promise<string> {
    const opened: ImageBitmap[] = [];
    try {
        return await drawWith(opened, mapUrl, storageUrl);
    } finally {
        // Large tilesets are given back at once, drawn or not, rather than when the browser gets to it
        for (const bitmap of opened) bitmap.close();
    }
}

/** Draws the room, adding every picture it opens to `opened`. */
async function drawWith(opened: ImageBitmap[], mapUrl: string, storageUrl: URL | undefined): Promise<string> {
    const read = async (url: string): Promise<Response> => {
        if (!mayRead(url, storageUrl)) throw new Error(`Not read for a picture: ${url}`);
        // A redirect could lead to any site
        const response = await fetch(url, {
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(WAIT_MS),
        });
        if (!response.ok) throw new Error(`${response.status} for ${url}`);
        return response;
    };
    const image = async (url: string) => {
        const bitmap = await createImageBitmap(await (await read(url)).blob());
        opened.push(bitmap);
        return bitmap;
    };

    const saved = new URL(mapUrl).pathname.endsWith(".wam");
    const wam = saved ? WAMFileFormat.parse(wamFileMigration.migrate(await (await read(mapUrl)).json())) : undefined;
    const tiledUrl = wam ? new URL(wam.mapUrl, mapUrl).toString() : mapUrl;
    const map = (await (await read(tiledUrl)).json()) as ITiledMap;
    const crop = pictureCrop(map, wam);
    if (!crop) throw new Error(`No size in the map ${tiledUrl}`);

    const { below, above } = tilesIn(map, crop);
    const sheets = new Map<string, ImageBitmap>();
    // All of them waited for, so that none is opened after the others were given back
    const loaded = await Promise.allSettled(
        [...new Set([...below, ...above].map((tile) => tile.tileset.image))].map(async (path) =>
            sheets.set(path, await image(new URL(path, tiledUrl).toString()))
        )
    );
    const missing = loaded.find((sheet): sheet is PromiseRejectedResult => sheet.status === "rejected");
    if (missing) throw missing.reason;
    const objects = wam ? await objectsIn(wam, crop, mapUrl, storageUrl, read, image) : [];

    // Drawn at the map's own size first: tiles scaled one by one show lines between them
    const shrink = sceneScale(crop);
    const [scene, onScene] = canvas(Math.ceil(crop.width * shrink), Math.ceil(crop.height * shrink));
    onScene.scale(shrink, shrink);
    onScene.fillStyle = "#14121e";
    onScene.fillRect(0, 0, crop.width, crop.height);
    onScene.translate(-crop.x, -crop.y);
    for (const tile of below) drawTile(onScene, tile, sheets);
    for (const object of objects) onScene.drawImage(object.image, object.x, object.y);
    for (const tile of above) drawTile(onScene, tile, sheets);

    const [picture, onPicture] = canvas(PICTURE.width, PICTURE.height);
    onPicture.imageSmoothingQuality = "high";
    onPicture.drawImage(scene, 0, 0, PICTURE.width, PICTURE.height);
    return picture.toDataURL("image/jpeg", 0.86);
}

/** 1 for any usual map. One with huge tiles is drawn smaller, so that no map can ask for a huge canvas. */
export function sceneScale({ width, height }: Pick<Box, "width" | "height">): number {
    return Math.min(1, SCENE_MOST / Math.max(width, height));
}

function canvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const element = document.createElement("canvas");
    element.width = width;
    element.height = height;
    const context = element.getContext("2d");
    if (!context) throw new Error("No canvas to draw on");
    return [element, context];
}

/** The part of the map the picture shows, in map pixels: around where people arrive, never past the map's edges. */
export function pictureCrop(map: ITiledMap, wam: Wam | undefined): Box | undefined {
    const { tilewidth = 0, tileheight = 0 } = map;
    const mapWidth = (map.width ?? 0) * tilewidth;
    const mapHeight = (map.height ?? 0) * tileheight;
    if (!(mapWidth > 0 && mapHeight > 0)) return undefined;

    const shape = PICTURE.width / PICTURE.height;
    const width = Math.min(TILES_WIDE * tilewidth, mapWidth, mapHeight * shape);
    const height = width / shape;
    const middle = arrival(map, wam) ?? { x: mapWidth / 2, y: mapHeight / 2 };
    const within = (value: number, most: number) => Math.round(Math.max(0, Math.min(value, most)));
    return {
        x: within(middle.x - width / 2, mapWidth - width),
        y: within(middle.y - height / 2, mapHeight - height),
        width: Math.round(width),
        height: Math.round(height),
    };
}

/** Where people arrive: the room's own default arrival area, else the map's "start" layer. */
function arrival(map: ITiledMap, wam: Wam | undefined): { x: number; y: number } | undefined {
    const area = wam?.areas.find((candidate) =>
        candidate.properties.some(
            (property) => property.type === "start" && property.isDefault === true && isAreaPropertyActive(property)
        )
    );
    if (area) return { x: area.x + area.width / 2, y: area.y + area.height / 2 };

    const start = flattenGroupLayersMap(map).find(
        (layer): layer is TileLayer =>
            layer.type === "tilelayer" && (layer.name === "start" || layer.name.endsWith("/start"))
    );
    if (!start) return undefined;
    const cells = cellsOf(start).flatMap((gid, index) => (gid ? [index] : []));
    if (cells.length === 0) return undefined;
    const middle = cells[Math.floor(cells.length / 2)];
    return {
        x: ((middle % start.width) + 0.5) * (map.tilewidth ?? 0),
        y: (Math.floor(middle / start.width) + 0.5) * (map.tileheight ?? 0),
    };
}

/** A layer's tiles, as numbers. Packed layers are not read by the game either. */
function cellsOf(layer: TileLayer): number[] {
    const { data } = layer;
    if (Array.isArray(data)) return data;
    if (typeof data !== "string" || layer.compression) return [];
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    return Array.from({ length: Math.floor(bytes.length / 4) }, (_, index) => view.getUint32(index * 4, true));
}

export interface Tile {
    tileset: ImageTileset;
    /** Where it is in the tileset's picture. */
    from: Box;
    x: number;
    y: number;
    opacity: number;
    flipX: boolean;
    flipY: boolean;
    /** Turned over its diagonal, before the flips. */
    diagonal: boolean;
}

/** The tiles that show in this part of the map, in the order they are drawn: under the people and objects, and over. */
export function tilesIn(map: ITiledMap, crop: Box): { below: Tile[]; above: Tile[] } {
    const { tilewidth = 0, tileheight = 0 } = map;
    // Only a tileset with one picture is drawn by the game
    const tilesets = map.tilesets
        .filter((tileset): tileset is ImageTileset => "image" in tileset && typeof tileset.image === "string")
        .sort((a, b) => (b.firstgid ?? 0) - (a.firstgid ?? 0));
    const layers = flattenGroupLayersMap(map);
    const people = layers.findIndex((layer) => layer.type === "objectgroup" && layer.name === "floorLayer");

    const below: Tile[] = [];
    const above: Tile[] = [];
    layers.forEach((layer, depth) => {
        if (layer.type !== "tilelayer" || layer.visible === false || layer.opacity === 0) return;
        const into = people !== -1 && depth > people ? above : below;
        cellsOf(layer).forEach((raw, index) => {
            const gid = raw & 0x1fffffff;
            const tileset = gid ? tilesets.find((candidate) => gid >= (candidate.firstgid ?? 0)) : undefined;
            if (!tileset) return;
            const width = tileset.tilewidth ?? tilewidth;
            const height = tileset.tileheight ?? tileheight;
            // A tile larger than the grid stands on its cell's bottom edge
            const x = ((index % layer.width) + (layer.x ?? 0)) * tilewidth;
            const y = (Math.floor(index / layer.width) + (layer.y ?? 0) + 1) * tileheight - height;
            if (x + width <= crop.x || x >= crop.x + crop.width) return;
            if (y + height <= crop.y || y >= crop.y + crop.height) return;

            const id = gid - (tileset.firstgid ?? 0);
            const margin = tileset.margin ?? 0;
            const spacing = tileset.spacing ?? 0;
            const columns =
                tileset.columns ||
                Math.floor(((tileset.imagewidth ?? 0) - 2 * margin + spacing) / (width + spacing)) ||
                1;
            into.push({
                tileset,
                from: {
                    x: margin + (id % columns) * (width + spacing),
                    y: margin + Math.floor(id / columns) * (height + spacing),
                    width,
                    height,
                },
                x,
                y,
                opacity: layer.opacity ?? 1,
                flipX: (raw & 0x80000000) !== 0,
                flipY: (raw & 0x40000000) !== 0,
                diagonal: (raw & 0x20000000) !== 0,
            });
        });
    });
    return { below, above };
}

function drawTile(context: CanvasRenderingContext2D, tile: Tile, sheets: Map<string, ImageBitmap>) {
    const sheet = sheets.get(tile.tileset.image);
    if (!sheet) return;
    const { x, y, width, height } = tile.from;
    context.save();
    context.globalAlpha = tile.opacity;
    context.translate(tile.x + width / 2, tile.y + height / 2);
    context.scale(tile.flipX ? -1 : 1, tile.flipY ? -1 : 1);
    if (tile.diagonal) context.transform(0, 1, 1, 0, 0, 0);
    context.drawImage(sheet, x, y, width, height, -width / 2, -height / 2, width, height);
    context.restore();
}

/** The objects placed in this part of the room, back to front. One that can't be read is left out. */
async function objectsIn(
    wam: Wam,
    crop: Box,
    wamUrl: string,
    storageUrl: URL | undefined,
    read: (url: string) => Promise<Response>,
    image: (url: string) => Promise<ImageBitmap>
): Promise<{ image: ImageBitmap; x: number; y: number }[]> {
    const placed = Object.values(wam.entities).filter(
        ({ x, y }) =>
            x > crop.x - OBJECT_REACH &&
            x < crop.x + crop.width &&
            y > crop.y - OBJECT_REACH &&
            y < crop.y + crop.height
    );
    if (placed.length === 0) return [];

    const urls = wam.entityCollections.map((collection) => collection.url);
    // Only a room in this game's storage has uploaded objects there
    if (storageUrl && new URL(wamUrl).origin === storageUrl.origin) {
        urls.push(customEntityCollectionUrl(wamUrl, storageUrl.toString()));
    }
    const kinds = new Map<string, { image: string; depthOffset: number }>();
    const lists = await Promise.allSettled(
        urls.map(async (url) => {
            const list: EntityCollectionRaw = entitiesFileMigration.migrate(await (await read(url)).json());
            return { url, list };
        })
    );
    for (const answer of lists) {
        if (answer.status === "rejected") continue;
        answer.value.list.collection.forEach((kind: EntityRawPrefab) =>
            kinds.set(kind.id, {
                image: new URL(kind.imagePath, answer.value.url).toString(),
                depthOffset: kind.depthOffset ?? 0,
            })
        );
    }

    const images = new Map<string, ImageBitmap>();
    await Promise.allSettled(
        [...new Set(placed.flatMap(({ prefabRef }) => kinds.get(prefabRef.id)?.image ?? []))].map(async (url) =>
            images.set(url, await image(url))
        )
    );
    return placed
        .flatMap(({ x, y, prefabRef }) => {
            const kind = kinds.get(prefabRef.id);
            const drawn = kind && images.get(kind.image);
            return drawn ? [{ image: drawn, x, y, depth: y + drawn.height + kind.depthOffset }] : [];
        })
        .sort((a, b) => a.depth - b.depth);
}
