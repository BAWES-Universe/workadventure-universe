import type { DeleteCustomEntityMessage } from "@workadventure/messages";
import * as Sentry from "@sentry/node";
import { mapsManager } from "../MapsManager";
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
                await removeLateCopies([...pathsInWorld.keys()], pictureIds, removed);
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

/**
 * Another map-storage can place a copy while the delete runs, in any room of the world, also one that held none. Looks
 * at every room's file until none holds one, and adds what it takes out to what a failed delete puts back.
 */
async function removeLateCopies(mapKeys: string[], pictureIds: string[], removed: RemovedCopies[]): Promise<void> {
    /* eslint-disable no-await-in-loop -- one room at a time, and each look depends on the last */
    for (let look = 1; ; look++) {
        const holding: string[] = [];
        for (const key of mapKeys) {
            const entities = (await mapsManager.readStoredGameMap(key)).getGameMapEntities();
            if (pictureIds.some((id) => (entities?.findEntitiesByPrefabId(id).length ?? 0) > 0)) holding.push(key);
        }
        if (holding.length === 0) return;
        if (look > 3) throw new Error(`Copies keep appearing in ${holding.join(", ")}`);
        for (const key of holding) {
            await mapsManager.loadLatest(key);
            const taken = takeCopies(mapsManager.getGameMap(key)?.getGameMapEntities(), pictureIds);
            const room = removed.find((candidate) => candidate.mapKey === key);
            if (room) Object.assign(room.entities, taken);
            else removed.push({ mapKey: key, entities: taken });
            await mapsManager.saveMapNow(key);
        }
    }
    /* eslint-enable no-await-in-loop */
}
