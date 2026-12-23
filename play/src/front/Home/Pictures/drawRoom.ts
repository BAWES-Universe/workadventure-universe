import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import type { WAMEntityData } from "@workadventure/map-editor";
import {
    ENTITIES_FOLDER_PATH,
    ENTITY_COLLECTION_FILE,
    EntityCollectionRaw,
    WAMFileFormat,
} from "@workadventure/map-editor";
import { entitiesFileMigration } from "@workadventure/map-editor/src/Migrations/EntitiesFileMigration";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import { isMapDetailsData, isRoomRedirect } from "@workadventure/messages";
import axios from "axios";
import { axiosToPusher } from "../../Connection/AxiosUtils";
import { PUBLIC_MAP_STORAGE_PREFIX } from "../../Enum/EnvironmentVariable";
import { localUserStore } from "../../Connection/LocalUserStore";
import type { PictureFraming } from "./PictureFraming";
import { framingOf, PAINTED_SCALE } from "./PictureFraming";
import type { DrawnLayer, MapBox, PlacedTile } from "./RoomMapView";
import { drawnLayers, entranceOf, mapSizeOf, tileSizeOf, tilesetOf, tilesIn, viewAround } from "./RoomMapView";

/**
 * Draws a room as the game shows it, from the room's own files (its map, its tilesets and the objects placed with the
 * room editor), without opening the room. Nothing is asked from its creator, and it shows the room as it is now.
 */

/** 26 of the usual 32px squares: enough of the room to know it, and an avatar-sized thing in it can still be made out. */
const VIEW_WIDTH = 832;
/** A painting stays clear at half its size, so as good as the whole room is kept: 60 squares, in as many pixels. */
const PAINTED_VIEW_WIDTH = 1920;
const VIEW_SHAPE = 16 / 9;
/** Objects start at their top left corner: one this far away can still reach into the picture. */
const LARGEST_OBJECT = 640;

interface Tileset {
    firstgid: number;
    image?: string;
    tilewidth: number;
    tileheight: number;
    columns?: number;
    imagewidth?: number;
    margin?: number;
    spacing?: number;
    tileoffset?: { x: number; y: number };
    /** A tileset made of separate pictures has one here for each tile, and no "image" of its own. */
    tiles?: { id: number; image?: string }[];
    /** What its pictures' addresses are relative to: the map's own file, or the tileset's. */
    baseUrl: string;
}

interface RoomFiles {
    map: ITiledMap;
    mapUrl: string;
    wam: WAMFileFormat | undefined;
    wamUrl: string | undefined;
}

async function getJson(url: string): Promise<unknown> {
    return (await axios.get<unknown>(url, { timeout: 20_000 })).data;
}

/** Where a room's files are, asked the way the game asks when it opens the room: only who may open it is answered. */
async function filesOf(roomUrl: string): Promise<RoomFiles> {
    let playUri = new URL(roomUrl, window.location.href);
    for (let redirects = 0; redirects < 5; redirects++) {
        // eslint-disable-next-line no-await-in-loop
        const { data } = await axiosToPusher.get<unknown>("map", {
            params: { playUri: playUri.toString(), authToken: localUserStore.getAuthToken() },
        });
        const redirect = isRoomRedirect.safeParse(data);
        if (redirect.success) {
            playUri = new URL(redirect.data.redirectUrl, window.location.href);
            continue;
        }
        const details = isMapDetailsData.parse(data);
        if (!details.wamUrl) {
            if (!details.mapUrl) throw new Error("The room has no map");
            // eslint-disable-next-line no-await-in-loop
            const map = (await getJson(details.mapUrl)) as ITiledMap;
            return { map, mapUrl: details.mapUrl, wam: undefined, wamUrl: undefined };
        }
        const wamUrl = new URL(details.wamUrl, window.location.href).toString();
        // eslint-disable-next-line no-await-in-loop
        const wam = WAMFileFormat.parse(wamFileMigration.migrate(await getJson(wamUrl)));
        const mapUrl = new URL(wam.mapUrl, wamUrl).toString();
        // eslint-disable-next-line no-await-in-loop
        return { map: (await getJson(mapUrl)) as ITiledMap, mapUrl, wam, wamUrl };
    }
    throw new Error("The room's address keeps leading to another one");
}

/** One picture is asked for once, however many tiles and objects are cut from it. One that is missing is left out. */
function imageLoader(): (url: string) => Promise<HTMLImageElement | undefined> {
    const images = new Map<string, Promise<HTMLImageElement | undefined>>();
    return (url) => {
        const asked = images.get(url);
        if (asked) return asked;
        const image = new Promise<HTMLImageElement | undefined>((resolve) => {
            const element = new Image();
            // Without it the browser would not let the drawing be saved.
            element.crossOrigin = "anonymous";
            element.onload = () => resolve(element);
            element.onerror = () => resolve(undefined);
            element.src = url;
        });
        images.set(url, image);
        return image;
    };
}

async function tilesetsOf(map: ITiledMap, mapUrl: string): Promise<Tileset[]> {
    const tilesets = await Promise.all(
        map.tilesets.map(async (tileset): Promise<Tileset | undefined> => {
            const firstgid = tileset.firstgid ?? 1;
            if (!("source" in tileset)) return { ...(tileset as unknown as Tileset), firstgid, baseUrl: mapUrl };
            const source = new URL(String(tileset.source), mapUrl).toString();
            try {
                return { ...((await getJson(source)) as Tileset), firstgid, baseUrl: source };
            } catch {
                return undefined;
            }
        })
    );
    return tilesets.filter((tileset): tileset is Tileset => tileset !== undefined);
}

function drawTile(
    context: CanvasRenderingContext2D,
    tile: PlacedTile,
    cellHeight: number,
    tileset: Tileset,
    image: HTMLImageElement
): void {
    const index = tile.id - tileset.firstgid;
    const alone = tileset.image === undefined;
    const width = alone ? image.naturalWidth : tileset.tilewidth;
    const height = alone ? image.naturalHeight : tileset.tileheight;
    let sourceX = 0;
    let sourceY = 0;
    if (!alone) {
        const margin = tileset.margin ?? 0;
        const spacing = tileset.spacing ?? 0;
        const columns = Math.floor((image.naturalWidth - margin * 2 + spacing) / (width + spacing));
        if (columns <= 0) return;
        sourceX = margin + (index % columns) * (width + spacing);
        sourceY = margin + Math.floor(index / columns) * (height + spacing);
        if (sourceY + height > image.naturalHeight) return;
    }
    // A tile stands on the bottom left of its cell.
    const x = tile.x + (tileset.tileoffset?.x ?? 0);
    const y = tile.y + cellHeight - height + (tileset.tileoffset?.y ?? 0);
    if (!tile.mirrored && !tile.flipped && !tile.turned) {
        context.drawImage(image, sourceX, sourceY, width, height, x, y, width, height);
        return;
    }
    context.save();
    context.translate(x + width / 2, y + height / 2);
    context.scale(tile.mirrored ? -1 : 1, tile.flipped ? -1 : 1);
    if (tile.turned) context.transform(0, 1, 1, 0, 0, 0);
    context.drawImage(image, sourceX, sourceY, width, height, -width / 2, -height / 2, width, height);
    context.restore();
}

type Load = ReturnType<typeof imageLoader>;

async function drawLayer(
    context: CanvasRenderingContext2D,
    layer: DrawnLayer,
    map: ITiledMap,
    tilesets: Tileset[],
    view: MapBox,
    load: Load
): Promise<void> {
    const cell = tileSizeOf(map);
    const tiles = tilesIn(layer, cell, view).flatMap((tile) => {
        const tileset = tilesetOf(tilesets, tile.id);
        const path =
            tileset?.image ?? tileset?.tiles?.find((picture) => picture.id === tile.id - tileset.firstgid)?.image;
        return tileset && path ? [{ tile, tileset, url: new URL(path, tileset.baseUrl).toString() }] : [];
    });
    const images = new Map(
        await Promise.all([...new Set(tiles.map(({ url }) => url))].map(async (url) => [url, await load(url)] as const))
    );
    context.globalAlpha = layer.opacity;
    for (const { tile, tileset, url } of tiles) {
        const image = images.get(url);
        if (image) drawTile(context, tile, cell.height, tileset, image);
    }
    context.globalAlpha = 1;
}

/** The list of pictures people uploaded in the room editor, kept once for the room's world (GameScene has the same). */
function uploadsUrlOf(wamUrl: string): string | undefined {
    const { origin, pathname } = new URL(wamUrl);
    const parts = pathname.split("/").filter((part) => part !== "");
    // A path can start with the domain the rooms are kept under.
    const [universe, world, ...room] = parts[0]?.includes(".") ? parts.slice(1) : parts;
    if (room.length === 0) return undefined;
    const storage = new URL(PUBLIC_MAP_STORAGE_PREFIX || "/", origin).toString();
    return new URL(`${universe}/${world}${ENTITIES_FOLDER_PATH}/${ENTITY_COLLECTION_FILE}`, storage).toString();
}

interface ObjectPicture {
    url: string;
    depthOffset: number;
}

async function objectPictures(wam: WAMFileFormat, wamUrl: string): Promise<Map<string, ObjectPicture>> {
    const lists = [...wam.entityCollections.map(({ url }) => url), uploadsUrlOf(wamUrl)];
    const pictures = new Map<string, ObjectPicture>();
    await Promise.all(
        lists.map(async (list) => {
            if (!list) return;
            try {
                const url = new URL(list, wamUrl).toString();
                const raw = entitiesFileMigration.migrate((await getJson(url)) as EntityCollectionRaw);
                for (const { id, imagePath, depthOffset } of EntityCollectionRaw.parse(raw).collection) {
                    pictures.set(id, { url: new URL(imagePath, url).toString(), depthOffset: depthOffset ?? 0 });
                }
            } catch (error) {
                // The room is drawn without the objects of this list.
                console.info("Room picture: could not read a list of objects", list, error);
            }
        })
    );
    return pictures;
}

async function drawObjects(
    context: CanvasRenderingContext2D,
    { wam, wamUrl }: RoomFiles,
    view: MapBox,
    load: Load
): Promise<void> {
    if (!wam || !wamUrl) return;
    const near = Object.values(wam.entities).filter(
        (entity: WAMEntityData) =>
            entity.x < view.x + view.width &&
            entity.y < view.y + view.height &&
            entity.x > view.x - LARGEST_OBJECT &&
            entity.y > view.y - LARGEST_OBJECT
    );
    if (near.length === 0) return;
    const pictures = await objectPictures(wam, wamUrl);
    const drawn = await Promise.all(
        near.map(async (entity) => {
            const picture = pictures.get(entity.prefabRef.id);
            const image = picture && (await load(picture.url));
            return { entity, image, foot: entity.y + (image?.naturalHeight ?? 0) + (picture?.depthOffset ?? 0) };
        })
    );
    // What stands lower in the room is in front.
    drawn.sort((a, b) => a.foot - b.foot);
    for (const { entity, image } of drawn) {
        if (image) context.drawImage(image, entity.x, entity.y);
    }
}

function canvasOf(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot draw");
    return { canvas, context };
}

export interface DrawnRoom {
    blob: Blob;
    framing: PictureFraming;
}

async function save(canvas: HTMLCanvasElement): Promise<Blob> {
    const as = (type: string, quality: number) =>
        new Promise<Blob | null>((resolve) => {
            canvas.toBlob(resolve, type, quality);
        });
    const webp = await as("image/webp", 0.9);
    // A browser that cannot save WebP answers with a PNG, several times larger than a JPEG.
    const blob = webp?.type === "image/webp" ? webp : await as("image/jpeg", 0.92);
    if (!blob) throw new Error("The picture could not be saved");
    return blob;
}

/** The part of the room around its entrance, in the shape of a wide screen: as large as the game shows it, or half that. */
export async function drawRoom(roomUrl: string): Promise<DrawnRoom> {
    const files = await filesOf(roomUrl);
    const { map, mapUrl, wam } = files;
    const size = mapSizeOf(map);
    const { below, above } = drawnLayers(map);
    if (size.width === 0 || size.height === 0 || below.length + above.length === 0) {
        throw new Error("The room's map is empty");
    }
    const entrance = entranceOf(map, wam?.areas ?? []);
    const tilesets = await tilesetsOf(map, mapUrl);
    const load = imageLoader();

    const drawView = async (
        view: MapBox
    ): Promise<{ canvas: HTMLCanvasElement; context: CanvasRenderingContext2D }> => {
        const { canvas, context } = canvasOf(view.width, view.height);
        context.imageSmoothingEnabled = false;
        context.fillStyle = map.backgroundcolor ?? "#000000";
        context.fillRect(0, 0, view.width, view.height);
        context.translate(-view.x, -view.y);
        for (const layer of below) {
            // eslint-disable-next-line no-await-in-loop
            await drawLayer(context, layer, map, tilesets, view, load);
        }
        await drawObjects(context, files, view, load);
        for (const layer of above) {
            // eslint-disable-next-line no-await-in-loop
            await drawLayer(context, layer, map, tilesets, view, load);
        }
        return { canvas, context };
    };
    const doorIn = (view: MapBox, scale: number) => ({
        x: Math.round((entrance.x - view.x) * scale),
        y: Math.round((entrance.y - view.y) * scale),
    });

    const near = viewAround(entrance, size, VIEW_WIDTH, VIEW_SHAPE);
    const drawn = await drawView(near);
    const framing = framingOf(
        drawn.context.getImageData(0, 0, near.width, near.height).data,
        near.width,
        near.height,
        doorIn(near, 1)
    );
    const wide = viewAround(entrance, size, PAINTED_VIEW_WIDTH, VIEW_SHAPE);
    if (!framing.painted || wide.width <= near.width) return { blob: await save(drawn.canvas), framing };

    const { canvas: whole } = await drawView(wide);
    const { canvas, context } = canvasOf(
        Math.round(wide.width * PAINTED_SCALE),
        Math.round(wide.height * PAINTED_SCALE)
    );
    context.imageSmoothingQuality = "high";
    context.drawImage(whole, 0, 0, canvas.width, canvas.height);
    return {
        blob: await save(canvas),
        framing: framingOf(
            context.getImageData(0, 0, canvas.width, canvas.height).data,
            canvas.width,
            canvas.height,
            doorIn(wide, PAINTED_SCALE),
            PAINTED_SCALE
        ),
    };
}
