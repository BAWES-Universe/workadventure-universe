import { isDeepStrictEqual } from "node:util";
import type { MapsCacheSingleMapFormat } from "@workadventure/map-editor";
import { MapsCacheFileFormat, WAMFileFormat } from "@workadventure/map-editor";
import { WAMVersionHash } from "@workadventure/map-editor/src/WAMVersionHash";
import pLimit from "p-limit";
import * as Sentry from "@sentry/node";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import { reportFailure } from "@workadventure/shared-utils/src/ReportFailure";
import { FileNotFoundError } from "../Upload/FileNotFoundError";
import type { FileSystemInterface, FileVersion } from "../Upload/FileSystemInterface";
import { isWriteConflict } from "../Upload/WriteConflict";
import { ENABLE_WEB_HOOK, MAX_SIMULTANEOUS_FS_READS } from "../Enum/EnvironmentVariable";
import { mapPathUsingDomain } from "./PathMapper";
import type { WebHookService } from "./WebHookService";

/**
 * What a caught value says, for an error message. An Error says its message and a primitive its text; any other
 * object (a file system error that is not an Error) says its fields. A reference back to one of its own parents shows
 * as "[Circular]" instead of making the formatting itself throw; the same object met twice in different places is
 * not a cycle and is written out both times.
 */
function describeCaught(caught: unknown): string {
    if (caught instanceof Error) return caught.message;
    if (typeof caught !== "object" || caught === null) return String(caught);
    const ancestors: unknown[] = [];
    try {
        return JSON.stringify(caught, function (this: unknown, _key, value: unknown) {
            if (typeof value !== "object" || value === null) return value;
            // `this` is the object holding this value: whatever was entered after it has been left.
            while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
            if (ancestors.includes(value)) return "[Circular]";
            ancestors.push(value);
            return value;
        });
    } catch {
        return Object.prototype.toString.call(caught);
    }
}

function cacheEntry(wam: WAMFileFormat): MapsCacheSingleMapFormat {
    return {
        mapUrl: wam.mapUrl,
        vendor: wam.vendor,
        metadata: {
            ...wam.metadata,
            areasSearchable: wam.areas.filter((area) =>
                area.properties?.some((property) => "searchable" in property && property.searchable)
            ).length,
            entitiesSearchable: Object.values(wam.entities).filter((entity) =>
                entity.properties?.some((property) => "searchable" in property && property.searchable)
            ).length,
        },
    };
}

// A list left with entries to repair says so in its version too: an older map-storage does not know `unrepaired`, and
// rebuilds from the files a list of a version it does not expect.
const UNREPAIRED_VERSION = `${WAMVersionHash}-unrepaired`;

function setEntry(list: MapsCacheFileFormat, path: string, entry: MapsCacheSingleMapFormat | undefined): void {
    if (entry) list.maps[path] = entry;
    else delete list.maps[path];
    forgetUnrepaired(list, [path]);
}

function forgetUnrepaired(list: MapsCacheFileFormat, paths: string[]): void {
    const left = list.unrepaired?.filter((path) => !paths.includes(path));
    if (left?.length) list.unrepaired = left;
    else {
        delete list.unrepaired;
        list.version = WAMVersionHash;
    }
}

// A store that names no version of what it returned cannot be asked to refuse a stale write.
function ifNamed(version: FileVersion): FileVersion | undefined {
    return version.etag || version.absent ? version : undefined;
}

/**
 * Manages the cache file containing the list of maps.
 * Also, will call the webhook automatically when an update is made to the cache file.
 */
export class MapListService {
    // Each cache file's last queued operation also waits for every earlier operation on that file.
    private readonly pending = new Map<string, Promise<unknown>>();
    // A failed background update can leave a readable, current-format list pointing at the old map.
    private readonly repairs = new Map<string, { domain: string; domainsByPath: Map<string, string> }>();

    public static readonly CACHE_NAME = "__cache.json";
    // A queued repair is retried without waiting for someone to read the list: other processes read it too.
    private static readonly REPAIR_RETRY_MS = 30_000;
    private retryTimer?: ReturnType<typeof setTimeout>;
    private draining = false;
    // Rooms whose file is being written: listing them comes after, which a process stopped first never does.
    // One entry for each call: several rooms can wait on one promise, as a ZIP's do.
    private readonly writing = new Set<{ domain: string; path: string; done: Promise<unknown> }>();
    // Kept short, as every wait of a shutdown: a write still pending after it is only noted in the list.
    private static readonly WRITE_WAIT_MS = 2_000;
    // A room that takes longer to read stays queued for repair, and does not hold up the list.
    public static repairReadMs = 5_000;
    // All the rooms one answer of the list reads back, together. What is left stays queued.
    public static repairBudgetMs = 10_000;
    // When a room that another writer marked is read again: its file write can still have been on its way.
    public static lateWriteChecksMs = [30_000, 300_000];

    private static maxReadLimit = pLimit(MAX_SIMULTANEOUS_FS_READS);
    // Reads made to repair the list that the store has not answered, waited for or not.
    private readonly repairReadLimit = pLimit(MAX_SIMULTANEOUS_FS_READS);
    // Rooms whose repair read is queued or unanswered, by list and path: none is asked for twice.
    private readonly repairReading = new Set<string>();

    constructor(
        private fileSystem: FileSystemInterface,
        private webHookService: WebHookService,
        // null confirms a deletion. undefined means to read the durable file.
        private readonly getUnsavedWam?: (key: string) => Promise<WAMFileFormat | undefined | null>
    ) {}

    public generateCacheFile(domain: string): Promise<void> {
        return this.limit(domain, async () => {
            await this.generateCacheFileNoLimit(domain);
        });
    }

    /** Gives the list back only if another writer's changes kept it from being stored. */
    private async generateCacheFileNoLimit(domain: string): Promise<MapsCacheFileFormat | undefined> {
        const cacheFilePath = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        let unstored: MapsCacheFileFormat | undefined;
        /* eslint-disable no-await-in-loop -- each attempt depends on what the last one found */
        for (let attempt = 1; ; attempt++) {
            // Looked at before the rooms are read: whatever another map-storage lists from now on refuses this write.
            const { noted, version } = await this.readNotedNoLimit(cacheFilePath);
            const built = await this.readAllRoomsNoLimit(domain);
            // Looked at again: where the store cannot refuse the write, a repair noted during the scan would be lost.
            const since = await this.readNotedNoLimit(cacheFilePath);
            const unrepaired = [...new Set([...noted, ...since.noted])];
            const list = unrepaired.length ? { ...built, version: UNREPAIRED_VERSION, unrepaired } : built;
            try {
                await this.writeCacheFileNoLimit(domain, list, ifNamed(version));
                break;
            } catch (error) {
                if (!isWriteConflict(error)) throw error;
                if (attempt < 5) continue;
                // Another writer's list stays: it can hold repairs noted there. Where it differs, repair it later.
                await this.queueDifferencesNoLimit(domain, list);
                unstored = list;
                break;
            }
        }
        /* eslint-enable no-await-in-loop */
        if (ENABLE_WEB_HOOK) {
            this.webHookService.callWebHook(domain, undefined, "update");
        }
        return unstored;
    }

    /** Queues a repair for each room the stored list shows otherwise than the files did. */
    private async queueDifferencesNoLimit(domain: string, built: MapsCacheFileFormat): Promise<void> {
        const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        let listed: MapsCacheFileFormat["maps"] = {};
        try {
            listed = MapsCacheFileFormat.parse(JSON.parse(await this.fileSystem.readFileAsString(key))).maps;
        } catch (error) {
            // With no list, the next reader builds one from the files.
            if (error instanceof FileNotFoundError) return;
            console.error(`[${new Date().toISOString()}] Could not compare the map list`, key, error);
            Sentry.captureException(error);
        }
        // As the list would hold it, without fields left undefined.
        const wanted = MapsCacheFileFormat.parse(JSON.parse(JSON.stringify(built))).maps;
        const repair = this.repairs.get(key) ?? { domain, domainsByPath: new Map<string, string>() };
        for (const path of new Set([...Object.keys(wanted), ...Object.keys(listed)])) {
            if (!isDeepStrictEqual(listed[path], wanted[path])) repair.domainsByPath.set(path, domain);
        }
        if (repair.domainsByPath.size) {
            this.repairs.set(key, repair);
            this.retryRepairsLater();
        }
    }

    /** The repairs noted in the list that is about to be replaced, and the version of that list. */
    private async readNotedNoLimit(cacheFilePath: string): Promise<{ noted: string[]; version: FileVersion }> {
        const version: FileVersion = {};
        let current: string;
        try {
            current = await this.fileSystem.readFileAsString(cacheFilePath, version);
        } catch (error) {
            // A store that fails to answer has not said there is no list.
            if (!(error instanceof FileNotFoundError)) throw error;
            return { noted: [], version: { absent: true } };
        }
        try {
            return { noted: MapsCacheFileFormat.parse(JSON.parse(current)).unrepaired ?? [], version };
        } catch {
            return { noted: [], version };
        }
    }

    private async readAllRoomsNoLimit(domain: string): Promise<MapsCacheFileFormat> {
        const files = await this.fileSystem.listFiles(mapPathUsingDomain("/", domain), ".wam");

        const wamFiles: MapsCacheFileFormat = {
            version: WAMVersionHash,
            maps: {},
        };

        const promises: Promise<{ wamFilePath: string; wam: WAMFileFormat }>[] = [];
        for (const wamFilePath of files) {
            promises.push(
                MapListService.maxReadLimit(async () => {
                    return this.readWamFile(wamFilePath, domain);
                })
            );
        }

        /*const promises: Promise<{ wamFilePath: string; wam: WAMFileFormat }>[] = [];
        for (const wamFilePath of files) {
            promises.push(this.readWamFile(wamFilePath, domain));
        }*/

        const settledPromises = await Promise.allSettled(promises);
        for (const outcome of settledPromises) {
            if (outcome.status === "fulfilled") {
                wamFiles.maps[outcome.value.wamFilePath] = {
                    mapUrl: outcome.value.wam.mapUrl,
                    metadata: outcome.value.wam.metadata,
                    vendor: outcome.value.wam.vendor,
                };
            } else {
                Sentry.captureException(outcome.reason);
                console.error(`[${new Date().toISOString()}]`, outcome.reason);
            }
        }

        return wamFiles;
    }

    private async readWamFile(
        wamFilePath: string,
        domain: string
    ): Promise<{ wamFilePath: string; wam: WAMFileFormat }> {
        try {
            const virtualPath = mapPathUsingDomain(wamFilePath, domain);
            const wamFileString = await this.fileSystem.readFileAsString(virtualPath);
            return {
                wamFilePath: wamFilePath,
                wam: WAMFileFormat.parse(wamFileMigration.migrate(JSON.parse(wamFileString))),
            };
        } catch (e) {
            throw new Error(
                `Error while trying to read WAM file "${wamFilePath}" to generate cache: ${describeCaught(
                    e
                )}. Skipping this file for cache generation.`,
                { cause: e }
            );
        }
    }

    private async limit<T>(domain: string, fn: () => Promise<T>): Promise<T> {
        // Several hosts can share one __cache.json when domain names are disabled in storage paths.
        const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        const previous = this.pending.get(key) ?? Promise.resolve();
        // A failed operation reports its error to its own caller, without blocking the next refresh.
        const current = previous.then(fn, fn);
        this.pending.set(key, current);
        try {
            return await current;
        } finally {
            if (this.pending.get(key) === current) this.pending.delete(key);
        }
    }

    /** For a change to one room's file made on request, from before the write until its entry is queued. */
    public whileWriting<T>(domain: string, wamFilePath: string, write: () => Promise<T>): Promise<T> {
        const running = write();
        const entry = { domain, path: wamFilePath.replace(/^\//, ""), done: running };
        this.writing.add(entry);
        const forget = () => this.writing.delete(entry);
        running.then(forget, forget);
        return running;
    }

    /**
     * Notes rooms in the list, which keeps what others wrote there. A list that cannot be marked is discarded, so that
     * it is rebuilt from the files.
     */
    private noteOrDiscard(domain: string, paths: string[]): Promise<unknown> {
        const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        return this.limit(domain, () => this.markUnrepairedNoLimit(domain, paths))
            .catch(() => this.fileSystem.deleteFiles(key))
            .catch((error: unknown) => {
                console.error("Could not discard the out-of-date map list", key, error);
                Sentry.captureException(error);
            });
    }

    private noteWrites(): Promise<unknown> {
        // One update of each list: a ZIP's hundreds of rooms must not take a turn each while the process stops.
        const lists = new Map<string, { domain: string; paths: string[] }>();
        for (const { domain, path } of this.writing) {
            const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
            const list = lists.get(key) ?? { domain, paths: [] };
            list.paths.push(path);
            lists.set(key, list);
        }
        return Promise.all([...lists.values()].map(({ domain, paths }) => this.noteOrDiscard(domain, paths)));
    }

    private noteRepairs(): Promise<unknown> {
        return Promise.all(
            [...this.repairs.values()].map(({ domain, domainsByPath }) =>
                this.noteOrDiscard(domain, [...domainsByPath.keys()])
            )
        );
    }

    private repairEntryInTime(path: string, domain: string): Promise<MapsCacheSingleMapFormat | undefined> {
        return this.inTime(this.readRepairEntry(path, domain));
    }

    /** Gives up waiting for a room after a while. The read itself goes on. */
    private inTime<T>(read: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        return Promise.race([
            read,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                    () => reject(new Error("Reading the room took too long")),
                    MapListService.repairReadMs
                );
                timer.unref?.();
            }),
        ]).finally(() => clearTimeout(timer));
    }

    /** Called once HTTP and gRPC have stopped accepting work, including edits that queued a refresh. */
    public async drain(): Promise<void> {
        // The repairs below are the last ones: a timer must not start more while their notifications are awaited.
        this.draining = true;
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        // A request cut off by the stopping server can still be writing. Noted before anything is waited for, as the
        // process can be stopped at any moment; a write that gets to list its room takes the note out again.
        if (this.writing.size) {
            await this.noteWrites();
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                Promise.allSettled([...this.writing].map(({ done }) => done)),
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, MapListService.WRITE_WAIT_MS);
                }),
            ]);
            clearTimeout(timer);
        }
        await Promise.allSettled(this.pending.values());
        // The next process knows nothing of the queued repairs: noted before they are tried, as reading a room can be
        // slow and the process can be stopped while it is.
        await this.noteRepairs();
        // The WAMs have been flushed. Repair failed refreshes even if nobody opened /maps before restart.
        const results = await Promise.allSettled(
            [...this.repairs.values()].map(({ domain }) => this.readCacheFile(domain))
        );
        // Noted again: the attempt above rewrites the list.
        await this.noteRepairs();
        // Again: a repair above can have read a room's file before a write that is still on its way.
        await this.noteWrites();
        // A final repair can itself start a notification. Finish those requests before process exit.
        await this.webHookService.drain();
        for (const result of results) {
            if (result.status === "rejected") throw result.reason;
        }
        if (this.repairs.size) throw new Error("Could not repair all map list entries before shutdown");
    }

    /** For a change that skips the normal update, such as a failed batch: verify these keys on the next read or shutdown. */
    public queueRemovalRepairs(domain: string, removedKeys: string[]): Promise<void> {
        const prefix = mapPathUsingDomain("/", domain);
        const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        return this.limit(domain, () => {
            const repair = this.repairs.get(key) ?? { domain, domainsByPath: new Map<string, string>() };
            for (const removed of removedKeys) {
                if (removed.startsWith(prefix)) repair.domainsByPath.set(removed.slice(prefix.length), domain);
            }
            if (repair.domainsByPath.size) {
                this.repairs.set(key, repair);
                this.retryRepairsLater();
            }
            return Promise.resolve();
        });
    }

    private retryRepairsLater(): void {
        if (this.retryTimer || this.draining) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            Promise.allSettled([...this.repairs.values()].map(({ domain }) => this.readCacheFile(domain)))
                .then(() => {
                    if (this.repairs.size) this.retryRepairsLater();
                })
                .catch((error) => {
                    console.error(error);
                    reportFailure("map-storage/Services/MapListService", "Could not retry map list repairs", error);
                });
        }, MapListService.REPAIR_RETRY_MS);
        this.retryTimer.unref?.();
    }

    private refresh(domain: string, path: string, update: () => Promise<void>): Promise<void> {
        const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        return this.limit(domain, async () => {
            // Looked up after the update: rebuilding a missing list on the way can start the queue.
            try {
                await update();
                const repair = this.repairs.get(key);
                repair?.domainsByPath.delete(path);
                if (repair && !repair.domainsByPath.size) this.repairs.delete(key);
            } catch (error) {
                const repair = this.repairs.get(key) ?? { domain, domainsByPath: new Map<string, string>() };
                repair.domainsByPath.set(path, domain);
                this.repairs.set(key, repair);
                this.retryRepairsLater();
                throw error;
            }
        });
    }

    /**
     * Notes in the list itself that an entry is out of date. For a change already answered with success: a process that
     * stops before the retry would otherwise leave nobody to repair it.
     */
    public noteUnrepaired(domain: string, wamFilePath: string): Promise<void> {
        const path = wamFilePath.startsWith("/") ? wamFilePath.substring(1) : wamFilePath;
        return this.limit(domain, () => this.markUnrepairedNoLimit(domain, [path]));
    }

    private markUnrepairedNoLimit(domain: string, paths: string[]): Promise<void> {
        return this.changeCacheFileNoLimit(domain, (list) => {
            list.unrepaired = [...new Set([...(list.unrepaired ?? []), ...paths])];
            list.version = UNREPAIRED_VERSION;
        });
    }

    /** Changes one thing in the list, and keeps what another map-storage wrote there in the meantime. */
    private async changeCacheFileNoLimit(
        domain: string,
        change: (list: MapsCacheFileFormat, retried: boolean, shared: boolean) => void | Promise<void>
    ): Promise<void> {
        /* eslint-disable no-await-in-loop -- each attempt depends on what the last one found */
        for (let attempt = 1; ; attempt++) {
            const version: FileVersion = {};
            const list = await this.readCacheFileNoLimit(domain, version);
            await change(list, attempt > 1, version.etag !== undefined);
            try {
                await this.writeCacheFileNoLimit(domain, list, ifNamed(version));
                return;
            } catch (error) {
                if (attempt >= 3 || !isWriteConflict(error)) throw error;
            }
        }
        /* eslint-enable no-await-in-loop */
    }

    public async updateWAMFileInCache(domain: string, wamFilePath: string, wamFile: WAMFileFormat): Promise<void> {
        if (wamFilePath.startsWith("/")) wamFilePath = wamFilePath.substring(1);
        return this.refresh(domain, wamFilePath, async () => {
            const listed = await this.changeEntryNoLimit(domain, wamFilePath, cacheEntry(wamFile));
            if (ENABLE_WEB_HOOK) {
                this.webHookService.callWebHook(domain, wamFilePath, listed ? "update" : "delete");
            }
        });
    }

    public async deleteWAMFileInCache(domain: string, wamFilePath: string): Promise<void> {
        return await this.limit(domain, async () => {
            if (wamFilePath.startsWith("/")) {
                wamFilePath = wamFilePath.substring(1);
            }
            const listed = await this.changeEntryNoLimit(domain, wamFilePath, undefined);
            if (ENABLE_WEB_HOOK) {
                this.webHookService.callWebHook(domain, wamFilePath, listed ? "update" : "delete");
            }
        });
    }

    /** Sets or removes one room's entry, and says whether the room is listed afterwards. */
    private async changeEntryNoLimit(
        domain: string,
        path: string,
        wanted: MapsCacheSingleMapFormat | undefined
    ): Promise<boolean> {
        let listed: MapsCacheSingleMapFormat | undefined;
        await this.changeCacheFileNoLimit(domain, async (list, retried, shared) => {
            // Another writer of a shared store can have listed something newer than this change holds: where they
            // differ, look at the room itself.
            const listedOtherwise = list.maps[path] !== undefined && !isDeepStrictEqual(list.maps[path], wanted);
            // Bounded: this holds up everyone else's turn at the list. A room too slow to read is repaired later.
            const entry = retried || (shared && listedOtherwise) ? await this.repairEntryInTime(path, domain) : wanted;
            setEntry(list, path, entry);
            listed = entry;
        });
        return listed !== undefined;
    }

    private async readRepairEntry(path: string, domain: string): Promise<MapsCacheSingleMapFormat | undefined> {
        const pending = await this.getUnsavedWam?.(mapPathUsingDomain(path, domain));
        if (pending === null) return undefined;
        if (pending) return cacheEntry(pending);
        try {
            return cacheEntry((await this.readWamFile(path, domain)).wam);
        } catch (error) {
            if (error instanceof Error && error.cause instanceof FileNotFoundError) return undefined;
            throw error;
        }
    }

    public readCacheFile(domain: string): Promise<MapsCacheFileFormat> {
        return this.limit(domain, async () => {
            const key = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
            // A peer can publish a new list while we are fetching the WAMs. Keep the repair queued on conflict.
            const version: FileVersion = {};
            const cache = await this.readCacheFileNoLimit(domain, version);
            let repair = this.repairs.get(key);
            // Noted by a process that stopped before it could repair them.
            if (cache.unrepaired?.length) {
                repair ??= { domain, domainsByPath: new Map<string, string>() };
                const noted = cache.unrepaired.filter((path) => !repair?.domainsByPath.has(path));
                for (const path of noted) repair.domainsByPath.set(path, domain);
                if (noted.length) this.lookAgainLater(domain, noted);
                this.repairs.set(key, repair);
                // Not left to the next reader if this attempt fails.
                this.retryRepairsLater();
            }
            if (!repair) return cache;

            // A failed repair must not make a readable list unavailable or block other repairs.
            const next = { ...cache, maps: { ...cache.maps } };
            const repaired = new Map<string, string>();
            await this.repairWithinBudget(key, repair.domainsByPath, (path, sourceDomain, entry) => {
                if (entry) next.maps[path] = entry;
                else delete next.maps[path];
                repaired.set(path, sourceDomain);
            });
            if (!repaired.size) return cache;
            forgetUnrepaired(next, [...repaired.keys()]);
            try {
                await this.writeCacheFileNoLimit(domain, next, ifNamed(version));
            } catch (error) {
                Sentry.captureException(error);
                console.error("Could not persist repaired map list", key, error);
                return cache;
            }
            for (const [path, sourceDomain] of repaired) {
                repair.domainsByPath.delete(path);
                if (ENABLE_WEB_HOOK) {
                    this.webHookService.callWebHook(
                        sourceDomain,
                        path,
                        Object.prototype.hasOwnProperty.call(next.maps, path) ? "update" : "delete"
                    );
                }
            }
            if (!repair.domainsByPath.size) this.repairs.delete(key);
            return next;
        });
    }

    /**
     * Reads back the rooms to repair and hands over each one read in time, so that the list is not held up by many
     * slow ones. Those started and not read go to the back of the queue, behind the ones not tried yet.
     */
    private async repairWithinBudget(
        list: string,
        queued: Map<string, string>,
        found: (path: string, domain: string, entry: MapsCacheSingleMapFormat | undefined) => void
    ): Promise<void> {
        const unfinished = new Map<string, string>();
        let over = false;
        let waiting = false;
        const reads = [...queued].map(([path, domain]) => {
            const reading = JSON.stringify([list, path]);
            // Still on its way from an earlier attempt: it stays queued for one after that.
            if (this.repairReading.has(reading)) {
                waiting = true;
                return Promise.resolve();
            }
            this.repairReading.add(reading);
            return new Promise<void>((done) => {
                void this.repairReadLimit(async () => {
                    if (over) {
                        this.repairReading.delete(reading);
                        return done();
                    }
                    unfinished.set(path, domain);
                    const read = this.readRepairEntry(path, domain);
                    this.inTime(read)
                        .then((entry) => {
                            if (over) return;
                            found(path, domain, entry);
                            unfinished.delete(path);
                        })
                        .catch((error) => {
                            Sentry.captureException(error);
                            console.error("Could not repair map list entry", path, error);
                        })
                        .finally(done);
                    // The place is held until the store answers: not waiting any longer does not stop the read.
                    await read.catch(() => undefined);
                    this.repairReading.delete(reading);
                });
            });
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            Promise.all(reads),
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, MapListService.repairBudgetMs);
                timer.unref?.();
            }),
        ]);
        clearTimeout(timer);
        over = true;
        for (const [path, domain] of unfinished) {
            queued.delete(path);
            queued.set(path, domain);
        }
        if (unfinished.size || waiting) this.retryRepairsLater();
    }

    /** A repair read from a file as it was is out of date again once a late write lands: the rooms are read again. */
    private lookAgainLater(domain: string, paths: string[]): void {
        const keys = paths.map((path) => mapPathUsingDomain("/" + path, domain));
        for (const wait of MapListService.lateWriteChecksMs) {
            setTimeout(() => {
                if (this.draining) return;
                this.queueRemovalRepairs(domain, keys)
                    .then(() => this.readCacheFile(domain))
                    .catch((error) => {
                        console.error("Could not look at map list entries again", keys, error);
                        reportFailure(
                            "map-storage/Services/MapListService",
                            "Could not look at map list entries again",
                            error
                        );
                    });
            }, wait).unref?.();
        }
    }

    private async readCacheFileNoLimit(domain: string, version?: FileVersion, nbTry = 0): Promise<MapsCacheFileFormat> {
        try {
            const cacheFilePath = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
            const cacheFileString = await this.fileSystem.readFileAsString(cacheFilePath, version);
            const cacheFile = MapsCacheFileFormat.parse(JSON.parse(cacheFileString));
            if (cacheFile.version !== WAMVersionHash && cacheFile.version !== UNREPAIRED_VERSION) {
                // The cache file might not be up to the latest version. We need to regenerate it.
                throw new Error(
                    "The cache file for domain " +
                        domain +
                        " might not be up to the latest version. We need to regenerate it."
                );
            }
            return cacheFile;
        } catch (e: unknown) {
            if (nbTry === 0) {
                console.info(`[${new Date().toISOString()}] Trying to regenerate the cache file`);
                // The file does not exist. Let's generate it
                const unstored = await this.generateCacheFileNoLimit(domain).catch((error: unknown) => {
                    this.reportUnreadableList(domain, error);
                    throw error;
                });
                if (unstored) {
                    // Answer with what the files say. A write based on it may only create the list, never replace one.
                    if (version) Object.assign(version, { etag: undefined, absent: true });
                    return unstored;
                }
                return this.readCacheFileNoLimit(domain, version, nbTry + 1);
            }
            this.reportUnreadableList(domain, e);
            throw e;
        }
    }

    private reportUnreadableList(domain: string, e: unknown): void {
        console.error(`[${new Date().toISOString()}] Error while trying to read a cache file for domain ${domain}:`, e);
        Sentry.captureException(
            new Error(`Error while trying to read a cache file for domain ${domain}: ${describeCaught(e)}`, {
                cause: e,
            }),
            { extra: { domain } }
        );
    }

    private async writeCacheFileNoLimit(
        domain: string,
        cacheFile: MapsCacheFileFormat,
        version?: FileVersion
    ): Promise<void> {
        const cacheFilePath = mapPathUsingDomain("/" + MapListService.CACHE_NAME, domain);
        await this.fileSystem.writeStringAsFile(cacheFilePath, JSON.stringify(cacheFile, null, 2), version);
    }
}
