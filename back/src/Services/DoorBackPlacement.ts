import type { AreaData, DoorLook } from "@workadventure/map-editor";
import { doorArea, doorOf, isAreaPropertyActive } from "@workadventure/map-editor";
import type { ITiledMap, ITiledMapLayer } from "@workadventure/tiled-map-type-guard";

type Box = { x: number; y: number; width: number; height: number };

function flatLayers(layers: ITiledMapLayer[]): ITiledMapLayer[] {
    return layers.flatMap((layer) => (layer.type === "group" ? flatLayers(layer.layers) : [layer]));
}

function centreOf(box: Box) {
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Where people arrive in a room when a link names no place: its default start area, else its "start" layer. */
export function startPoint(areas: AreaData[], map: ITiledMap): { x: number; y: number } {
    const defaultStart = areas.find((area) =>
        area.properties.some(
            (property) => property.type === "start" && property.isDefault === true && isAreaPropertyActive(property)
        )
    );
    if (defaultStart) return centreOf(defaultStart);

    const tileWidth = map.tilewidth ?? 32;
    const tileHeight = map.tileheight ?? 32;
    const layer = flatLayers(map.layers).find((candidate) => candidate.name === "start");
    if (layer?.type === "tilelayer" && Array.isArray(layer.data)) {
        const cells = layer.data.flatMap((tile, index) => (tile ? [index] : []));
        if (cells.length > 0) {
            const width = layer.width;
            const column = cells.reduce((sum, cell) => sum + (cell % width), 0) / cells.length;
            const row = cells.reduce((sum, cell) => sum + Math.floor(cell / width), 0) / cells.length;
            return { x: (column + 0.5) * tileWidth, y: (row + 0.5) * tileHeight };
        }
    }
    return { x: ((map.width ?? 0) * tileWidth) / 2, y: ((map.height ?? 0) * tileHeight) / 2 };
}

function collidingTiles(map: ITiledMap): Set<number> {
    const colliding = new Set<number>();
    for (const tileset of map.tilesets) {
        if (!("tiles" in tileset) || !tileset.tiles) continue;
        for (const tile of tileset.tiles) {
            if (tile.properties?.some((property) => property.name === "collides" && property.value === true)) {
                colliding.add((tileset.firstgid ?? 1) + tile.id);
            }
        }
    }
    return colliding;
}

/** Whether people can walk over every tile the box touches, and it is on the map. */
function isWalkable(box: Box, map: ITiledMap, colliding: Set<number>): boolean {
    const tileWidth = map.tilewidth ?? 32;
    const tileHeight = map.tileheight ?? 32;
    const columns = map.width ?? 0;
    const rows = map.height ?? 0;
    if (box.x < 0 || box.y < 0 || box.x + box.width > columns * tileWidth || box.y + box.height > rows * tileHeight) {
        return false;
    }
    const layers = flatLayers(map.layers);
    for (let row = Math.floor(box.y / tileHeight); row <= Math.floor((box.y + box.height - 1) / tileHeight); row++) {
        for (
            let column = Math.floor(box.x / tileWidth);
            column <= Math.floor((box.x + box.width - 1) / tileWidth);
            column++
        ) {
            for (const layer of layers) {
                if (layer.type !== "tilelayer" || !Array.isArray(layer.data)) continue;
                // The three high bits of a tile say how it is flipped.
                if (colliding.has((layer.data[row * layer.width + column] ?? 0) & 0x1fffffff)) return false;
            }
        }
    }
    return true;
}

function overlaps(a: Box, b: Box): boolean {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Spots tried around the arrival point, nearest and most natural first: a little above it, then to the sides. */
const SPOTS = [
    [0, -96],
    [0, -160],
    [-128, -32],
    [128, -32],
    [-128, -128],
    [128, -128],
    [0, 128],
] as const;

/**
 * Where to stand a door back: near where people arrive, on open floor, without them arriving inside it. Undefined when
 * none of those spots is free: a door nobody can reach, or one they arrive in, must not be saved.
 */
export function doorBackArea(look: DoorLook, areas: AreaData[], map: ITiledMap, objects: Box[] = []): Box | undefined {
    const start = startPoint(areas, map);
    const colliding = collidingTiles(map);
    // Start areas and other doors are kept clear; a large room-wide area does not block the spot.
    const taken = areas.filter((area) => doorOf(area) || area.properties.some((property) => property.type === "start"));
    const candidates = SPOTS.map(([dx, dy]) => doorArea(look, start.x + dx, start.y + dy));
    return candidates.find((box) => {
        // The floor in front of the door has to be free too, or it can't be walked into.
        const approach = { ...box, height: box.height + 32 };
        return (
            isWalkable(approach, map, colliding) &&
            // Placed objects are walls too, under the door and in front of it.
            !objects.some((tile) => overlaps(tile, approach)) &&
            !taken.some((area) => overlaps(area, box))
        );
    });
}
