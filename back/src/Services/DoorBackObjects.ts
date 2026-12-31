import { ENTITIES_FOLDER_PATH, ENTITY_COLLECTION_FILE, type WAMFileFormat } from "@workadventure/map-editor";
import { mapFetcher } from "@workadventure/map-editor/src/MapFetcher";
import { entitiesFileMigration } from "@workadventure/map-editor/src/Migrations/EntitiesFileMigration";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import { isAxiosError } from "axios";
import {
    INTERNAL_MAP_STORAGE_URL,
    PUBLIC_MAP_STORAGE_PREFIX,
    PUBLIC_MAP_STORAGE_URL,
    STORE_VARIABLES_FOR_LOCAL_MAPS,
} from "../Enum/EnvironmentVariable";

type Box = { x: number; y: number; width: number; height: number };

function storageBase(): string | undefined {
    return PUBLIC_MAP_STORAGE_URL ? `${PUBLIC_MAP_STORAGE_URL.replace(/\/+$/, "")}/` : undefined;
}

/** Where the objects people uploaded in this room's world are listed: the same file the game reads. */
function uploadsUrl(wamUrl: string): string | undefined {
    const base = storageBase();
    if (!base) return undefined;
    const path = wamUrl.startsWith(base) ? wamUrl.slice(base.length) : new URL(wamUrl).pathname;
    const parts = path.split("/").filter(Boolean);
    // A first part that is a domain is not the universe.
    const first = parts[0]?.includes(".") ? 1 : 0;
    if (parts.length < first + 3) return undefined;
    return new URL(`${parts[first]}/${parts[first + 1]}${ENTITIES_FOLDER_PATH}/${ENTITY_COLLECTION_FILE}`, base).href;
}

async function readFile(url: string): Promise<unknown> {
    const base = storageBase();
    // What map-storage keeps is read from it directly; anything else goes through the usual checks, as maps do.
    const response =
        base && url.startsWith(base)
            ? await mapFetcher.fetchFile(url, true, true, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX)
            : await mapFetcher.fetchFile(url, false, STORE_VARIABLES_FOR_LOCAL_MAPS);
    return response.data;
}

/**
 * The floor tiles that placed objects stand on, which the game does not let anyone walk over. Undefined when an
 * object's list could not be read, so where it blocks is not known.
 */
export async function blockedByObjects(
    roomUrl: string,
    wamUrl: string,
    wam: WAMFileFormat,
    map: ITiledMap
): Promise<Box[] | undefined> {
    const objects = Object.values(wam.entities ?? {});
    if (objects.length === 0) return [];

    const uploads = uploadsUrl(wamUrl);
    const lists = [
        ...(wam.entityCollections ?? []).map((list) => ({ url: new URL(list.url, roomUrl).href, optional: false })),
        // A world where nothing was uploaded has no such file.
        ...(uploads ? [{ url: uploads, optional: true }] : []),
    ];
    let unread = false;
    const read = await Promise.all(
        lists.map(async ({ url, optional }) => {
            try {
                return entitiesFileMigration.migrate(await readFile(url)).collection;
            } catch (error) {
                if (!(optional && isAxiosError(error) && error.response?.status === 404)) {
                    console.warn("Door back: could not read the objects listed at", url, error);
                    unread = true;
                }
                return [];
            }
        })
    );
    // By id alone, later lists winning, as the game finds them.
    const grids = new Map(read.flat().map((object) => [object.id, object.collisionGrid]));

    const tileWidth = map.tilewidth ?? 32;
    const tileHeight = map.tileheight ?? 32;
    const blocked: Box[] = [];
    for (const object of objects) {
        const { id } = object.prefabRef;
        if (!grids.has(id)) {
            if (unread) return undefined;
            // In none of the lists: the game does not draw it either.
            continue;
        }
        const column = Math.floor(object.x / tileWidth);
        const row = Math.floor(object.y / tileHeight);
        grids.get(id)?.forEach((cells, down) =>
            cells.forEach((cell, across) => {
                if (cell !== 1) return;
                blocked.push({
                    x: (column + across) * tileWidth,
                    y: (row + down) * tileHeight,
                    width: tileWidth,
                    height: tileHeight,
                });
            })
        );
    }
    return blocked;
}
