import type { DeleteCustomEntityMessage } from "@workadventure/messages";
import * as Sentry from "@sentry/node";
import { mapsManager } from "../MapsManager";
import { FileNotFoundError } from "../Upload/FileNotFoundError";
import type { CustomEntityCollectionService } from "./CustomEntityCollectionService";
import { listWorldMapKeys, removeCopiesEverywhere, restoreCopies, takeCopies } from "./CustomEntityCopies";
import type { RemovedCopies } from "./CustomEntityCopies";
import { withEditionLocks } from "./EditionLocks";

/**
 * Deletes an upload with every placed copy of it, in every room of the world, all together (#1690). If any room can't
 * be changed, or the upload can't be taken out of the collection, nothing is deleted anywhere.
 *
 * @returns The path inside the world of each other room, so the people in them are told.
 */
export async function deleteUploadEverywhere({
    mapKey,
    universeWorldPath,
    pictureIds,
    commandId,
    message,
    uploads,
    checkRights,
}: {
    mapKey: string;
    universeWorldPath: string;
    pictureIds: string[];
    commandId: string;
    message: DeleteCustomEntityMessage;
    uploads: CustomEntityCollectionService;
    /** Throws if this person may not delete the upload. Asked once every room is locked, before anything changes. */
    checkRights: () => Promise<void>;
}): Promise<string[]> {
    // The room the delete comes from is already locked by the edit; the other rooms of the world are locked here, so no
    // other edit changes them while their copies are taken out and saved.
    const { mapKeys } = await listWorldMapKeys(mapKey, universeWorldPath);
    return withEditionLocks(
        [...mapKeys.keys()].filter((key) => key !== mapKey),
        async () => {
            // The rights were checked before the locks were taken; an edit in another room may have put a copy
            // somewhere this person can't edit since. Nothing has changed yet, so a refusal leaves every room as it is.
            await checkRights();
            const { removed, pathsInWorld } = await removeCopiesEverywhere(
                mapKey,
                universeWorldPath,
                pictureIds,
                (key) => mapsManager.readGameMap(key),
                (key) => mapsManager.getOrLoadGameMap(key)
            );
            try {
                for (const { mapKey: key } of removed) {
                    // eslint-disable-next-line no-await-in-loop
                    await mapsManager.saveMapNow(key);
                }
                await removeLateCopies({
                    mapKey,
                    universeWorldPath,
                    pictureIds,
                    pathsInWorld,
                    removed,
                    checkRights,
                });
                await uploads.deleteEntities(pictureIds);
            } catch (e) {
                // Nothing is deleted: the copies come back in memory and in the files.
                restoreCopies(removed, (key) => mapsManager.getGameMap(key));
                for (const { mapKey: key } of removed) {
                    // eslint-disable-next-line no-await-in-loop
                    await mapsManager.saveMapNow(key).catch((saveError: unknown) => {
                        console.error(
                            `[${new Date().toISOString()}] Could not put the copies back in ${key}`,
                            saveError
                        );
                        Sentry.captureException(saveError);
                    });
                }
                throw e;
            }

            // The other rooms keep the command for a while, like any edit, so someone who joins right now still gets it.
            const told = new Set([...removed.map((room) => room.mapKey), ...mapsManager.getLoadedMaps()]);
            for (const key of told) {
                if (key === mapKey || !pathsInWorld.has(key)) continue;
                mapsManager.addCommandToQueue(key, {
                    id: commandId,
                    editMapMessage: {
                        message: {
                            $case: "deleteCustomEntityMessage",
                            deleteCustomEntityMessage: {
                                ...message,
                                wholeUpload: true,
                                pictureIds,
                            },
                        },
                    },
                });
            }
            return [...pathsInWorld.entries()].filter(([key]) => key !== mapKey).map(([, path]) => path);
        }
    );
}

/** Undefined for a room another writer removed meanwhile: there is nothing to take out of it. */
function unlessRemoved<T>(read: Promise<T>): Promise<T | undefined> {
    return read.catch((error: unknown) => {
        if (error instanceof FileNotFoundError) return undefined;
        throw error;
    });
}

/**
 * Another map-storage can place a copy while the delete runs, in any room of the world, also one that held none or was
 * only just made. Looks at every room's file until none holds one, and adds what it takes out to what a failed delete
 * puts back.
 */
async function removeLateCopies({
    mapKey,
    universeWorldPath,
    pictureIds,
    pathsInWorld,
    removed,
    checkRights,
}: {
    mapKey: string;
    universeWorldPath: string;
    pictureIds: string[];
    /** Every room the delete knows of, each already locked. Rooms made since are added. */
    pathsInWorld: Map<string, string>;
    removed: RemovedCopies[];
    checkRights: () => Promise<void>;
}): Promise<void> {
    const locked = new Set(pathsInWorld.keys());
    /* eslint-disable no-await-in-loop -- one room at a time, and each look depends on the last */
    for (let look = 1; ; look++) {
        const { mapKeys } = await listWorldMapKeys(mapKey, universeWorldPath);
        for (const [key, path] of mapKeys) pathsInWorld.set(key, path);
        const holding: string[] = [];
        for (const key of pathsInWorld.keys()) {
            const stored = await unlessRemoved(mapsManager.readStoredGameMap(key));
            const entities = stored?.getGameMapEntities();
            if (pictureIds.some((id) => (entities?.findEntitiesByPrefabId(id).length ?? 0) > 0)) holding.push(key);
        }
        if (holding.length === 0) return;
        if (look > 3) throw new Error(`Copies keep appearing in ${holding.join(", ")}`);
        await withEditionLocks(
            holding.filter((key) => !locked.has(key)),
            async () => {
                const loaded: string[] = [];
                for (const key of holding) {
                    const read = await unlessRemoved(mapsManager.loadLatest(key).then(() => key));
                    if (read !== undefined) loaded.push(read);
                }
                // Asked again with these copies in view: one can sit where this person can't edit.
                await checkRights();
                for (const key of loaded) {
                    const taken = takeCopies(mapsManager.getGameMap(key)?.getGameMapEntities(), pictureIds);
                    const room = removed.find((candidate) => candidate.mapKey === key);
                    if (room) Object.assign(room.entities, taken);
                    else removed.push({ mapKey: key, entities: taken });
                    await mapsManager.saveMapNow(key);
                }
            }
        );
    }
    /* eslint-enable no-await-in-loop */
}
