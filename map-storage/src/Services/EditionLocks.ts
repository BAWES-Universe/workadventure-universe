import { LockByKey } from "./LockByKey";

const mapLocks = new LockByKey<string>();
type Matches = (key: string) => boolean;
const edits = new Map<Promise<void>, string | undefined>();
const directoryChanges = new Map<Promise<void>, Matches>();

/** Wait for earlier edits (even a map still loading) and block later ones, including keys not yet loaded. */
export function withDirectoryChange(matches: Matches, change: () => Promise<void>): Promise<void> {
    const pending = [...directoryChanges.keys()];
    for (const [edit, key] of edits) {
        if (key === undefined || matches(key)) pending.push(edit);
    }
    const operation = Promise.allSettled(pending).then(change);
    directoryChanges.set(operation, matches);
    return operation.finally(() => directoryChanges.delete(operation));
}

function editMap(key: string | undefined, edit: () => Promise<void>): Promise<void> {
    const pending = [];
    for (const [change, matches] of directoryChanges) {
        if (key === undefined || matches(key)) pending.push(change);
    }
    const operation = pending.length ? Promise.allSettled(pending).then(edit) : edit();
    edits.set(operation, key);
    return operation.finally(() => edits.delete(operation));
}

/** Ordinary edits on different maps still run concurrently. */
export const editionLocks = {
    waitForLock: (key: string, callback: () => Promise<void>) =>
        editMap(key, () => mapLocks.waitForLock(key, callback)),
};

/**
 * Deleting an upload everywhere changes many rooms of a world at once, so it takes the lock of each of them. Two of
 * those deletes in the same world wait for each other here first; otherwise two of them could each hold one room and
 * wait for the other's room forever.
 */
const wholeUploadDeleteLocks = new LockByKey<string>();

/** Runs `run` while holding the lock of every given map. The keys are taken in the same order every time. */
export async function withEditionLocks<T>(keys: string[], run: () => Promise<T>): Promise<T> {
    const sorted = [...new Set(keys)].sort();
    let result!: T;
    const acquire = async (index: number): Promise<void> => {
        if (index === sorted.length) {
            result = await run();
            return;
        }
        // The outer whole-upload edit has already been admitted. Waiting again here would deadlock
        // with a directory operation waiting for that same edit to finish.
        await mapLocks.waitForLock(sorted[index], () => acquire(index + 1));
    };
    await acquire(0);
    return result;
}

/** The locks an edit takes: a whole-upload delete waits its turn in its world before it takes any room's lock. */
export function editionLocksFor(wholeUploadDelete: boolean, worldKey: string): Pick<LockByKey<string>, "waitForLock"> {
    if (!wholeUploadDelete) {
        return editionLocks;
    }
    return {
        waitForLock: (key, callback) =>
            wholeUploadDeleteLocks.waitForLock(worldKey, () =>
                editMap(undefined, () => mapLocks.waitForLock(key, callback))
            ),
    };
}
