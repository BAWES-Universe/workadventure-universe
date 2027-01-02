import { canManageCustomEntity, EntityPermissions } from "@workadventure/map-editor";
import type { EntityRawPrefab, GameMap } from "@workadventure/map-editor";
import type { EditMapCommandMessage } from "@workadventure/messages";
import { listWorldMapKeys } from "./CustomEntityCopies";
import { CustomEntityCollectionService } from "./CustomEntityCollectionService";

// What placed copies of an upload name as their collection
const CUSTOM_ENTITY_COLLECTION_NAME = "custom entities";

export type UploadsUser = { uuid: string; name: string; tags: string[]; canEdit: boolean };

export type WorldUpload = {
    /** The first picture's id; the other pictures are its sides and colours. */
    id: string;
    name: string;
    tags: string[];
    depthOffset: number;
    collisionGrid?: number[][];
    ownerId?: string;
    ownerName?: string;
    pictures: { id: string; imagePath: string; direction: string; color: string }[];
    /**
     * The maps holding copies, each as its path inside the world. Null for an uploader who may not look there: some
     * copy is where they can't edit, so only a map editor may replace or delete it.
     */
    places: { pathInWorld: string; count: number }[] | null;
};

/**
 * Every upload of a world this person may change, with where each is placed (#1628, #1690). Map editors get all of
 * them; anyone else only their own. Each map of the world is read once, however many uploads there are.
 */
export async function listWorldUploads(
    {
        mapKey,
        universeWorldPath,
        hostname,
        loadGameMap,
    }: {
        mapKey: string;
        universeWorldPath: string;
        hostname: string;
        loadGameMap: (key: string) => Promise<GameMap>;
    },
    user: UploadsUser
): Promise<WorldUpload[]> {
    const collection = new CustomEntityCollectionService(hostname, universeWorldPath);
    const pictures = await collection.listPictures();
    const groups = new Map<string, EntityRawPrefab[]>();
    for (const picture of pictures) {
        const first = picture.variantOf ?? picture.id;
        const group = groups.get(first) ?? [];
        // The first picture leads: its name and owner are the upload's
        if (picture.id === first) group.unshift(picture);
        else group.push(picture);
        groups.set(first, group);
    }
    const mine = [...groups.entries()].filter(([, group]) => canManageCustomEntity(group[0], user.uuid, user.canEdit));
    if (mine.length === 0) return [];

    const counts = new Map<string, Map<string, number>>();
    const elsewhere = new Set<string>();
    const uploadOf = new Map(mine.flatMap(([id, group]) => group.map((picture) => [picture.id, id] as const)));
    const { mapKeys } = await listWorldMapKeys(mapKey, universeWorldPath);
    for (const [key, pathInWorld] of mapKeys) {
        // eslint-disable-next-line no-await-in-loop
        const gameMap = await loadGameMap(key);
        const areas = gameMap.getGameMapAreas();
        const permissions = areas ? new EntityPermissions(areas, user.tags, false, user.uuid) : undefined;
        for (const copy of Object.values(gameMap.getGameMapEntities()?.getEntities() ?? {})) {
            if (copy.prefabRef.collectionName !== CUSTOM_ENTITY_COLLECTION_NAME) continue;
            const id = uploadOf.get(copy.prefabRef.id);
            if (!id) continue;
            const rooms = counts.get(id) ?? new Map<string, number>();
            rooms.set(pathInWorld, (rooms.get(pathInWorld) ?? 0) + 1);
            counts.set(id, rooms);
            if (!user.canEdit && !permissions?.canEdit({ x: copy.x, y: copy.y })) elsewhere.add(id);
        }
    }

    return mine.map(([id, group]) => {
        const [first] = group;
        return {
            id,
            name: first.name,
            tags: first.tags,
            depthOffset: first.depthOffset ?? 0,
            collisionGrid: first.collisionGrid,
            ownerId: first.ownerId,
            ownerName: first.ownerName,
            pictures: group.map(({ id: pictureId, imagePath, direction, color }) => ({
                id: pictureId,
                imagePath,
                direction,
                color,
            })),
            places: elsewhere.has(id)
                ? null
                : [...(counts.get(id) ?? [])].map(([pathInWorld, count]) => ({ pathInWorld, count })),
        };
    });
}

/** The reason map-storage gave for not doing what was asked, or undefined when it did it. */
export function refusalOf(answer: EditMapCommandMessage): string | undefined {
    const message = answer.editMapMessage?.message;
    return message?.$case === "errorCommandMessage" ? message.errorCommandMessage.reason : undefined;
}
