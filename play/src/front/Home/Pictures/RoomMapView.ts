import type { ITiledMap, ITiledMapLayer, ITiledMapTileset } from "@workadventure/tiled-map-type-guard";
import type { AreaData } from "@workadventure/map-editor";
import { isAreaPropertyActive } from "@workadventure/map-editor";

/**
 * What a picture of a room shows, worked out from its map file alone, without the game: which tiles, in which order,
 * and which part of the map (RoomPictures.ts draws it).
 */

export interface MapBox {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface DrawnLayer {
    /** One number a cell, row by row, as Tiled saves them: the tile, with the ways it is turned in the top bits. */
    tiles: number[];
    columns: number;
    opacity: number;
    offsetX: number;
    offsetY: number;
}

export interface PlacedTile {
    /** The tile's number in its map, without the ways it is turned. */
    id: number;
    mirrored: boolean;
    flipped: boolean;
    turned: boolean;
    x: number;
    y: number;
}

const MIRRORED = 0x80000000;
const FLIPPED = 0x40000000;
const TURNED = 0x20000000;
// The four top bits are never part of the number (the fourth turns the tiles of six-sided maps, which there are none of).
const TILE_NUMBER = 0x0fffffff;

/** Tiled saves a layer's tiles as a list of numbers, or packed in a text (four bytes a tile). */
function tilesOf(layer: { data?: unknown; compression?: unknown }): number[] {
    if (Array.isArray(layer.data)) return layer.data as number[];
    if (typeof layer.data !== "string" || layer.compression) return [];
    const bytes = Uint8Array.from(atob(layer.data), (letter) => letter.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    return Array.from({ length: Math.floor(bytes.length / 4) }, (_, i) => view.getUint32(i * 4, true));
}

/** The map's visible tile layers, split where the avatars walk: the object layer "floorLayer", as in the game. */
export function drawnLayers(map: ITiledMap): { below: DrawnLayer[]; above: DrawnLayer[] } {
    const below: DrawnLayer[] = [];
    const above: DrawnLayer[] = [];
    let current = below;

    const visit = (layers: ITiledMapLayer[], opacity: number, offsetX: number, offsetY: number) => {
        for (const layer of layers) {
            if (layer.type === "objectgroup" && layer.name === "floorLayer") current = above;
            if (layer.visible === false) continue;
            const layerOpacity = opacity * (layer.opacity ?? 1);
            const x = offsetX + (layer.offsetx ?? 0);
            const y = offsetY + (layer.offsety ?? 0);
            if (layer.type === "group") {
                visit(layer.layers, layerOpacity, x, y);
            } else if (layer.type === "tilelayer" && layerOpacity > 0) {
                const tiles = tilesOf(layer);
                const columns = layer.width ?? map.width ?? 0;
                if (tiles.length > 0 && columns > 0) {
                    current.push({ tiles, columns, opacity: layerOpacity, offsetX: x, offsetY: y });
                }
            }
        }
    };
    visit(map.layers, 1, 0, 0);
    return { below, above };
}

export function tileSizeOf(map: ITiledMap): { width: number; height: number } {
    return { width: map.tilewidth ?? 32, height: map.tileheight ?? 32 };
}

export function mapSizeOf(map: ITiledMap): { width: number; height: number } {
    const tile = tileSizeOf(map);
    return { width: (map.width ?? 0) * tile.width, height: (map.height ?? 0) * tile.height };
}

function middleOf(box: MapBox): { x: number; y: number } {
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Around where people walk in, looked for in the same order as StartPositionCalculator, or the middle of the map. */
export function entranceOf(map: ITiledMap, areas: readonly AreaData[]): { x: number; y: number } {
    const area = areas.find((area) =>
        area.properties.some(
            (property) => property.type === "start" && isAreaPropertyActive(property) && property.isDefault === true
        )
    );
    if (area) return middleOf(area);

    const size = mapSizeOf(map);
    let entrance: { x: number; y: number } | undefined;
    const visit = (layers: ITiledMapLayer[]) => {
        for (const layer of layers) {
            if (entrance) return;
            if (layer.type === "group") {
                visit(layer.layers);
            } else if (layer.type === "objectgroup") {
                const zone = layer.objects.find((object) => object.name === "start" && object.width && object.height);
                if (zone) {
                    entrance = middleOf({ x: zone.x, y: zone.y, width: zone.width ?? 0, height: zone.height ?? 0 });
                }
            } else if (layer.type === "tilelayer" && layer.name === "start") {
                const columns = layer.width ?? map.width ?? 0;
                const cells = tilesOf(layer).flatMap((tile, i) => (tile === 0 ? [] : [i]));
                if (cells.length === 0 || columns === 0) continue;
                const tile = tileSizeOf(map);
                const cell = cells[Math.floor(cells.length / 2)];
                entrance = {
                    x: ((cell % columns) + 0.5) * tile.width,
                    y: (Math.floor(cell / columns) + 0.5) * tile.height,
                };
            }
        }
    };
    visit(map.layers);
    return entrance ?? { x: size.width / 2, y: size.height / 2 };
}

/**
 * The part of the map in the picture: "width" of it, in the picture's shape, around the entrance and never past the
 * map's edges. A map smaller than that fills the picture.
 */
export function viewAround(
    entrance: { x: number; y: number },
    size: { width: number; height: number },
    width: number,
    shape: number
): MapBox {
    const viewWidth = Math.min(width, size.width, size.height * shape);
    const viewHeight = viewWidth / shape;
    const within = (middle: number, view: number, whole: number) =>
        Math.min(Math.max(middle - view / 2, 0), whole - view);
    return {
        x: Math.round(within(entrance.x, viewWidth, size.width)),
        y: Math.round(within(entrance.y, viewHeight, size.height)),
        width: Math.round(viewWidth),
        height: Math.round(viewHeight),
    };
}

/** The tiles of a layer in the picture, row by row. Tiles taller than a cell stand on their cell and reach up. */
export function tilesIn(layer: DrawnLayer, tile: { width: number; height: number }, view: MapBox): PlacedTile[] {
    // Room for the tall tiles that stand below the picture and reach into it, or start left of it.
    const ROWS_BELOW = 4;
    const COLUMNS_LEFT = 4;
    const rows = Math.ceil(layer.tiles.length / layer.columns);
    const firstColumn = Math.max(Math.floor((view.x - layer.offsetX) / tile.width) - COLUMNS_LEFT, 0);
    const lastColumn = Math.min(Math.ceil((view.x + view.width - layer.offsetX) / tile.width), layer.columns);
    const firstRow = Math.max(Math.floor((view.y - layer.offsetY) / tile.height), 0);
    const lastRow = Math.min(Math.ceil((view.y + view.height - layer.offsetY) / tile.height) + ROWS_BELOW, rows);

    const placed: PlacedTile[] = [];
    for (let row = firstRow; row < lastRow; row++) {
        for (let column = firstColumn; column < lastColumn; column++) {
            const saved = layer.tiles[row * layer.columns + column] ?? 0;
            const id = saved & TILE_NUMBER;
            if (id === 0) continue;
            placed.push({
                id,
                mirrored: (saved & MIRRORED) !== 0,
                flipped: (saved & FLIPPED) !== 0,
                turned: (saved & TURNED) !== 0,
                x: layer.offsetX + column * tile.width,
                y: layer.offsetY + row * tile.height,
            });
        }
    }
    return placed;
}

/** The tileset a tile comes from: the last one that starts at or before its number. */
export function tilesetOf<T extends Pick<ITiledMapTileset, "firstgid">>(
    tilesets: readonly T[],
    id: number
): T | undefined {
    let found: T | undefined;
    for (const tileset of tilesets) {
        if ((tileset.firstgid ?? 1) <= id && (tileset.firstgid ?? 1) >= (found?.firstgid ?? 0)) found = tileset;
    }
    return found;
}
