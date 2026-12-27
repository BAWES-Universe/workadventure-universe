import { LockByKey } from "./LockByKey";

const mapLocks = new LockByKey<string>();
const edits = new Map<Promise<void>, string>();
const directoryChanges = new Map<Promise<void>, string[]>();

export function atOrBelow(root: string, key: string): boolean {
    return !root || key === root || key.startsWith(root.endsWith("/") ? root : root + "/");
}

function overlaps(roots: string[], key: string): boolean {
    return roots.some((root) => atOrBelow(root, key) || atOrBelow(key, root));
}

/** Wait for earlier edits (even a map still loading) and block later ones, including keys not yet loaded. */
export function withDirectoryChange(roots: string[], change: () => Promise<void>): Promise<void> {
    const pending = [];
    for (const [operation, paths] of directoryChanges) {
        if (paths.some((key) => overlaps(roots, key))) pending.push(operation);
    }
    for (const [edit, key] of edits) {
        if (overlaps(roots, key)) pending.push(edit);
    }
    const operation = Promise.allSettled(pending).then(change);
    directoryChanges.set(operation, roots);
    return operation.finally(() => directoryChanges.delete(operation));
}

function editMap(key: string, edit: () => Promise<void>): Promise<void> {
    const pending = [];
    for (const [change, roots] of directoryChanges) {
        if (overlaps(roots, key)) pending.push(change);
    }
    const operation = pending.length ? Promise.allSettled(pending).then(edit) : edit();
    edits.set(operation, key);
    return operation.finally(() => edits.delete(operation));
}

/**
 * Inside a directory change: takes a room's lock at once and counts as an edit until the returned function has run its
 * callback, so that no edit of the room comes between, and a later directory change waits for it.
 */
async function hold(key: string): Promise<(callback: () => Promise<void>) => Promise<void>> {
    let run!: (callback: () => Promise<void>) => void;
    const callback = new Promise<() => Promise<void>>((resolve) => {
        run = resolve;
    });
    let taken!: () => void;
    const locked = new Promise<void>((resolve) => {
        taken = resolve;
    });
    const operation = mapLocks.waitForLock(key, async () => {
        taken();
        await (
            await callback
        )();
    });
    edits.set(operation, key);
    const done = operation.finally(() => edits.delete(operation));
    await Promise.race([locked, done]);
    return (next) => {
        run(next);
        return done;
    };
}

/** Ordinary edits on different maps still run concurrently. */
export const editionLocks = {
    waitForLock: (key: string, callback: () => Promise<void>) =>
        editMap(key, () => mapLocks.waitForLock(key, callback)),
    hold,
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

/** Takes the locks of the given maps and keeps them until the returned function is called. */
export async function holdEditionLocks(keys: string[]): Promise<() => Promise<void>> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
        release = resolve;
    });
    let taken!: () => void;
    const locked = new Promise<void>((resolve) => {
        taken = resolve;
    });
    const holding = withEditionLocks(keys, () => {
        taken();
        return released;
    });
    // `holding` ends first only if a lock could not be taken: waiting for `locked` alone would then never end.
    await Promise.race([locked, holding]);
    return () => {
        release();
        return holding;
    };
}

/** The locks an edit takes: a whole-upload delete waits its turn in its world before it takes any room's lock. */
export function editionLocksFor(wholeUploadDelete: boolean, worldKey: string): Pick<LockByKey<string>, "waitForLock"> {
    if (!wholeUploadDelete) {
        return editionLocks;
    }
    return {
        waitForLock: (key, callback) => {
            // Match listWorldMapKeys even when storage keys omit the host. An unknown scope covers all maps.
            const world = worldKey.slice(worldKey.indexOf("/") + 1);
            const start = key.indexOf(world + "/");
            const scope = start < 0 ? "" : key.slice(0, start + world.length);
            return wholeUploadDeleteLocks.waitForLock(worldKey, () =>
                editMap(scope, () => mapLocks.waitForLock(key, callback))
            );
        },
    };
}
