import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Command } from "@workadventure/map-editor";
import { GameMap, WAMFileFormat } from "@workadventure/map-editor";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import type { EditMapCommandMessage } from "@workadventure/messages";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import * as Sentry from "@sentry/node";
import { reportFailure } from "@workadventure/shared-utils/src/ReportFailure";
import { fileSystem } from "./fileSystem";
import { MapListService } from "./Services/MapListService";
import { WebHookService } from "./Services/WebHookService";
import { SECRET_KEY, WEB_HOOK_URL } from "./Enum/EnvironmentVariable";
import { editionLocks } from "./Services/EditionLocks";
import { FileNotFoundError } from "./Upload/FileNotFoundError";
import { UnsafeUpdateError } from "./Upload/UnsafeUpdateError";
import type { FileVersion } from "./Upload/FileSystemInterface";
import { baseAfterWrite, mergeWam } from "./Services/WamMerge";
import { uploadDetector } from "./Services/UploadDetector";
import { isRefusedOutright, isWriteConflict } from "./Upload/WriteConflict";

// The same content gets the same copy name, so repeats do not pile up.
const COPY_NAME_KEY = SECRET_KEY || randomBytes(32);

/** The name a kept copy gets, beside the room's file. The file server refuses it (RECOVERY_COPY). */
function copyPath(key: string, reason: "replaced" | "unsaved", content: string): string {
    const extension = path.posix.extname(key);
    const start = key.lastIndexOf("/") + 1;
    const stem = key.slice(start, key.length - extension.length);
    // Disks refuse a file name over 255 bytes, so a long room name is cut to leave space for the 64-digit hash.
    const space = 255 - Buffer.byteLength(`${extension}.${reason}-.bak`) - 64;
    let short = "";
    for (const character of stem) {
        if (Buffer.byteLength(short + character) > space) break;
        short += character;
    }
    // A dot left at the cut would make "..", which the disk store refuses.
    if (short !== stem) short = short.replace(/\.+$/, "");
    // Rooms can share a cut name, so those copy names also depend on the room.
    const name = createHmac("sha256", COPY_NAME_KEY)
        .update(short === stem ? content : `${key}\0${content}`)
        .digest("hex");
    return `${key.slice(0, start)}${short}${extension}.${reason}-${name}.bak`;
}

function fingerprint(content: string): string {
    return createHash("sha256").update(content).digest("hex");
}

function isJson(content: string): boolean {
    try {
        JSON.parse(content);
        return true;
    } catch {
        return false;
    }
}

type Persisted = {
    /** Fingerprint of the durable file this copy was edited from. */
    file: string;
    /** Fingerprint of the editor copy while it has nothing to save. */
    loaded?: string;
    /** The editor copy as last known durable: what a merge compares both sides with. */
    base: string;
    /** A write whose outcome is not yet known. */
    pending?: string;
    attempted?: string;
    /** Writes before that one whose outcome was never learnt either, oldest first. */
    earlier?: string[];
    version: FileVersion;
};

class MapsManager {
    private loadedMaps: Map<string, GameMap>;
    private loadedMapsCommandsQueue: Map<string, EditMapCommandMessage[]>;
    // For a map merged with another writer's file: that file's last command, and the last of ours already in it.
    private readonly mergedWith = new Map<string, { theirs: string; seen: string | undefined }>();
    // Loading may migrate the file. Remember both versions without keeping another copy of every map.
    private readonly persisted = new WeakMap<GameMap, Persisted>();
    private readonly checkedAt = new WeakMap<GameMap, number>();
    private readonly unconfirmedDeletes = new WeakSet<GameMap>();
    // Recovery checks: the latest one per map, and the one among them that has not started yet.
    private readonly confirmations = new Map<string, Promise<void>>();
    private readonly waitingConfirmations = new Map<string, Promise<void>>();
    // Keys of files a lost write may still land on. Kept until restart, whether or not the map is in memory.
    private readonly distrusted = new Set<string>();
    private readonly pendingPatches = new WeakMap<
        GameMap,
        { editor: string; published: string; onConfirmed?: () => void }
    >();

    // The address each map is edited under: the back servers know their rooms by it, not by the storage key.
    private readonly wamUrls = new Map<string, string>();

    private saveMapIntervals: Map<string, NodeJS.Timeout>;
    private mapLastChangeTimestamp: Map<string, number>;

    // HTTP uploads and editor commands must enqueue updates on the same cache writer.
    public readonly mapListService: MapListService;

    /**
     * Attempt to save the map from memory to file every time interval
     */
    private readonly AUTO_SAVE_INTERVAL_MS: number = 15 * 1000; // 15 seconds
    /**
     * Time after which the command will be removed from the commands queue
     */
    private readonly COMMAND_TIME_IN_QUEUE_MS: number = this.AUTO_SAVE_INTERVAL_MS * 2;
    /**
     * Kill saving map interval after given time of no changes done to the map
     */
    private readonly NO_CHANGE_DETECTED_MS: number = 1 * 20 * 1000; // 20 seconds

    /** The least time between two comparisons of one room with its file (see confirmWithStore). */
    private readonly COMPARE_SPACING_MS: number = 1000;
    // By room, not by copy in memory: a comparison can put a new copy in its place.
    private readonly comparedAt = new Map<string, number>();

    constructor() {
        this.loadedMaps = new Map<string, GameMap>();
        this.loadedMapsCommandsQueue = new Map<string, EditMapCommandMessage[]>();
        this.saveMapIntervals = new Map<string, NodeJS.Timeout>();
        this.mapLastChangeTimestamp = new Map<string, number>();
        this.mapListService = new MapListService(fileSystem, new WebHookService(WEB_HOOK_URL), async (key) => {
            // Do not acquire an edition lock from the cache queue: an upload can already hold it.
            // Leave eviction to the writer, but never publish edits to a possibly deleted file.
            const map = this.loadedMaps.get(key);
            if (map && this.unconfirmedDeletes.has(map)) {
                const present = await fileSystem.isFile(key);
                if (this.loadedMaps.get(key) !== map) throw new Error(`Map changed while checking ${key}`);
                if (!present) return null;
            }
            const pending = this.getUnsavedWam(key);
            const source = map && this.persisted.get(map);
            if (pending && source && "etag" in source.version) {
                // Never publish stale metadata over a peer's replacement. Use the durable
                // entry if this writer no longer owns the file it edited.
                const durable = await fileSystem.readFileAsString(key).catch((error: unknown) => {
                    if (error instanceof FileNotFoundError) return null;
                    throw error;
                });
                if (this.loadedMaps.get(key) !== map) throw new Error("Map changed during listing repair");
                if (durable === null) return null;
                const current = fingerprint(durable);
                if (current !== source.file && current !== source.pending) return undefined;
            }
            return pending;
        });
    }

    // Set just before the last save of a shutdown: an edit made after it would be listed and never saved.
    private closed = false;

    public closeEdits(): void {
        this.closed = true;
    }

    public async executeCommand(mapKey: string, domain: string, command: Command): Promise<void> {
        if (this.closed) throw new Error("Map storage is restarting. Please try again.");
        const gameMap = this.getGameMap(mapKey);
        if (!gameMap) {
            throw new Error('Could not find GameMap with key "' + mapKey + '"');
        }
        this.mapLastChangeTimestamp.set(mapKey, +new Date());
        if (!this.saveMapIntervals.has(mapKey)) {
            this.startSavingMapInterval(mapKey, this.AUTO_SAVE_INTERVAL_MS);
        }
        const wamFile = await command.execute();

        // Security check: Check that the map is valid after the change (it should be, but better safe than sorry)
        const map = gameMap.getWam();
        WAMFileFormat.parse(map);

        if (wamFile != undefined) {
            this.mapListService.updateWAMFileInCache(domain, mapKey.replace(domain, ""), wamFile).catch((e) => {
                console.error(e);
                reportFailure("map-storage/MapsManager", "in executeCommand", e);
            });
        }
    }

    // Called under the edition lock. A failed DELETE may have succeeded remotely.
    public async hasResidentMap(key: string): Promise<boolean> {
        const map = this.getGameMap(key);
        if (!map) return false;
        return this.unconfirmedDeletes.has(map) ? this.recheckRemoval(key) : true;
    }

    public markPendingPatch(key: string, bytes: string, onConfirmed?: () => void): void {
        const map = this.getGameMap(key);
        if (map) {
            // Even a clean resident may have no future edits to trigger reconciliation.
            this.keepSaving(key);
            this.pendingPatches.set(map, {
                editor: fingerprint(JSON.stringify(map.getWam())),
                published: fingerprint(bytes),
                onConfirmed,
            });
        }
    }

    /**
     * A write whose reply was lost can land after it was read back as missing. Every later save of this map reads the
     * file first, so a late write is merged in rather than overwritten, on a store without ETags too.
     */
    public distrustFile(key: string): void {
        this.distrusted.add(key);
        // The late write may land while nobody edits: look for it from the next save.
        if (this.getGameMap(key)) this.keepSaving(key);
    }

    // The PATCH reply and immediate readback both failed. Resolve the uncertain write under
    // the edit lock before accepting another edit, autosaving, or retrying the PATCH.
    public reconcilePendingPatch(key: string, stored: string): void {
        const map = this.getGameMap(key);
        if (!map) return;
        const current = fingerprint(stored);
        this.advanceBase(this.persisted.get(map), current);
        const patch = this.pendingPatches.get(map);
        if (!patch) return;
        if (current === patch.published) {
            if (patch.editor !== fingerprint(JSON.stringify(map.getWam())))
                throw new Error("Editor changed during PATCH");
            this.clearAfterUpload(key);
            patch.onConfirmed?.();
        } else {
            const source = this.persisted.get(map);
            if (current !== source?.file && current !== source?.pending) throw new Error("Map replaced during PATCH");
        }
        this.pendingPatches.delete(map);
    }

    // A save whose reply was lost turns out to be in the file: later merges compare with what it wrote, or what was
    // deleted since would come back. Edits made since it stay unsaved.
    private advanceBase(source: Persisted | undefined, current: string): void {
        if (!source?.attempted || current !== source.pending) return;
        source.base = source.attempted;
        source.file = current;
        // The writes before it can no longer land: a later return to one of them is another writer's change.
        source.earlier = undefined;
    }

    public rememberWamUrl(key: string, wamUrl: string): void {
        this.wamUrls.set(key, wamUrl);
    }

    /** Brings the copy in memory up to date with what the file now holds. Must run under the edition lock. */
    private async syncWithStore(key: string, stored: string, version: FileVersion): Promise<void> {
        const map = this.getGameMap(key);
        const source = map && this.persisted.get(map);
        if (!map || !source) return;
        const current = fingerprint(stored);
        const published = this.pendingPatches.get(map)?.published;
        if (current !== source.file && current !== source.pending && current !== published) {
            // Neither what we read nor what we wrote: someone else wrote this file.
            await this.adoptReplacement(key, map, stored, version);
        } else {
            this.reconcilePendingPatch(key, stored);
        }
    }

    /**
     * What this copy and another writer's file both started from. A write of ours whose reply was lost can be in that
     * file: what it shows of one counts as known, so that what was deleted here since stays deleted.
     */
    private mergeBase(
        source: { base: string; pending?: string; attempted?: string; earlier?: string[] },
        theirs: WAMFileFormat
    ) {
        const unconfirmed = [
            ...(source.earlier ?? []),
            ...(source.pending && source.attempted ? [source.attempted] : []),
        ];
        const durable = JSON.parse(source.base) as WAMFileFormat;
        let seen = durable.lastCommandId;
        const base = unconfirmed.reduce((known, attempt) => {
            const sent = JSON.parse(attempt) as WAMFileFormat;
            const next = baseAfterWrite(known, sent, theirs);
            // Their file shows something of that write, so they had it in front of them.
            if (!isDeepStrictEqual(next, known)) seen = sent.lastCommandId;
            return next;
        }, durable);
        return { base, seen };
    }

    /**
     * Another writer changed the file under this copy: the old and new map-storage containers overlapping during a
     * deploy, or a restore. Merge their file into our copy, so later edits are saved again and neither side is lost.
     */
    private async adoptReplacement(key: string, map: GameMap, stored: string, version: FileVersion): Promise<void> {
        const source = this.persisted.get(map);
        const ours = map.getWam();
        if (!source || !ours) return;

        let theirs: string;
        try {
            const read = new GameMap(this.getMockITiledMap(), wamFileMigration.migrate(JSON.parse(stored)));
            theirs = JSON.stringify(read.getWam());
        } catch (error) {
            // Never overwrite a file we cannot read. Keep our unsaved copy beside it and let the room be reloaded.
            if (source.loaded !== fingerprint(JSON.stringify(ours))) {
                await this.keepCopy(key, "unsaved", JSON.stringify(ours));
            }
            this.clearAfterUpload(key);
            Sentry.captureException(error);
            throw new Error("Map replaced during save with an unreadable file: " + key, { cause: error });
        }

        const written = JSON.parse(theirs) as WAMFileFormat;
        const { base, seen } = this.mergeBase(source, written);
        const { merged, clashed, superseded } = mergeWam(base, ours, written);
        if (clashed) await this.keepCopy(key, "replaced", stored);
        // The old container writes without conditions, so its older file can look like deletions.
        if (superseded) await this.keepCopy(key, "replaced", JSON.stringify(ours));
        if (this.loadedMaps.get(key) !== map) return;

        const next = new GameMap(this.getMockITiledMap(), merged);
        this.persisted.set(next, { file: fingerprint(stored), loaded: fingerprint(theirs), base: theirs, version });
        this.checkedAt.set(next, Date.now());
        this.loadedMaps.set(key, next);
        if (written.lastCommandId !== undefined) this.mergedWith.set(key, { theirs: written.lastCommandId, seen });
        else this.mergedWith.delete(key);
        const message = "Map file changed by another writer. Merged it into the editor copy.";
        console.warn(`[${new Date().toISOString()}] ${message}`, key, { clashed });
        Sentry.captureMessage(message, { level: "warning", extra: { key, clashed } });
        // The command queue cannot describe the other writer's changes: ask the people in the room to reload.
        const wamUrl = this.wamUrls.get(key);
        if (wamUrl) {
            // The list shows what one of the two writers last published, whichever side the merge kept.
            this.mapListService.queueRemovalRepairs(new URL(wamUrl).hostname, [key]).catch((error) => {
                console.error(`Could not queue the map list entry of ${key}`, error);
                Sentry.captureException(error);
            });
        }
        if (wamUrl && !isDeepStrictEqual(next.getWam(), ours)) {
            uploadDetector.refresh(wamUrl).catch((error) => {
                console.error(`Could not ask the room to reload ${key}`, error);
                Sentry.captureException(error);
            });
        }
        if (fingerprint(JSON.stringify(next.getWam())) !== fingerprint(theirs)) this.keepSaving(key);
    }

    /** `stored` with the changes this copy has not saved, as saving them would leave the file. Under the edition lock. */
    public async withUnsaved(key: string, stored: string): Promise<string> {
        const map = this.getGameMap(key);
        const source = map && this.persisted.get(map);
        const unsaved = this.getUnsavedWam(key);
        if (!source || !unsaved) return stored;
        const hash = fingerprint(stored);
        if (source.file === hash || source.pending === hash) return JSON.stringify(unsaved);
        // Another writer changed the file since: both sides' changes go in.
        const theirs = wamFileMigration.migrate(JSON.parse(stored));
        const { merged, clashed } = mergeWam(this.mergeBase(source, theirs).base, unsaved, theirs);
        if (clashed) await this.keepCopy(key, "replaced", stored);
        return JSON.stringify(merged);
    }

    /**
     * Before a file is replaced on request: keeps what it holds, in case it cannot be put back. The function returned
     * takes that copy away again, unless it was there before.
     */
    public async keepWhileReplacing(
        key: string,
        content: string
    ): Promise<{ copy: string; drop: () => Promise<void> }> {
        // A name of this upload's own: another upload replacing the same content keeps, and removes, its own copy.
        const copy = copyPath(key, "replaced", content + randomUUID());
        // A create sent twice can be told the file exists: it is then ours.
        if (
            !(await fileSystem.writeStringAsFileIfAbsent(copy, content)) &&
            (await fileSystem.readFileAsString(copy, undefined, true)) !== content
        ) {
            throw new Error(`Another file is under the recovery copy's name: ${copy}`);
        }
        return { copy, drop: () => fileSystem.deleteFiles(copy) };
    }

    /** Before a file is replaced on request: keeps the edits this copy has not saved. Under the edition lock. */
    public async keepUnsaved(key: string): Promise<void> {
        const unsaved = this.getUnsavedWam(key);
        if (unsaved) await this.keepCopy(key, "unsaved", JSON.stringify(unsaved));
    }

    /** Keeps a version that will not be in the room's file, so it can be recovered by hand. */
    private async keepCopy(key: string, reason: "replaced" | "unsaved", content: string): Promise<void> {
        const copy = copyPath(key, reason, content);
        // Something already under that name is a kept copy only if it holds this content.
        if (
            !(await fileSystem.writeStringAsFileIfAbsent(copy, content)) &&
            (await fileSystem.readFileAsString(copy, undefined, true).catch(() => undefined)) !== content
        ) {
            throw new Error(`Another file is under the recovery copy's name: ${copy}`);
        }
        console.error(`[${new Date().toISOString()}] Kept a copy of ${key} at ${copy}`);
        Sentry.captureMessage("Kept a copy of a map version", { level: "warning", extra: { key, copy } });
    }

    /**
     * For a map served from memory. Another map-storage can have saved it since it was loaded, so look at the file
     * again (at most every 15 seconds) without delaying this request.
     */
    public refreshFromStore(key: string): void {
        const map = this.getGameMap(key);
        const source = map && this.persisted.get(map);
        // Only a shared store can change under us. It is also the only one that returns an ETag.
        if (!map || !source || !("etag" in source.version)) return;
        if (Date.now() - (this.checkedAt.get(map) ?? 0) < this.AUTO_SAVE_INTERVAL_MS) return;
        this.checkedAt.set(map, Date.now());
        editionLocks
            .waitForLock(key, async () => {
                if (this.getGameMap(key) !== map) return;
                const version: FileVersion = {};
                const stored = await fileSystem.readFileAsString(key, version, true);
                await this.syncWithStore(key, stored, version);
            })
            .catch((error) => {
                console.error(`Could not check ${key} for changes`, error);
                Sentry.captureException(error);
            });
    }

    /**
     * Like refreshFromStore, but done before the answer: no throttle, and the caller waits. It also runs where the
     * store cannot make conditional writes. Anyone can ask, so each map has one comparison at a time: requests that
     * arrive during it share the next one, as the running one may have read the file before they asked.
     */
    public confirmWithStore(key: string): Promise<void> {
        const waiting = this.waitingConfirmations.get(key);
        if (waiting) return waiting;
        const next = (this.confirmations.get(key) ?? Promise.resolve())
            .catch(() => undefined)
            .then(async () => {
                // Anyone can ask, so a room is compared at most once a second. Late askers share this one.
                if (this.getGameMap(key)) {
                    const wait = (this.comparedAt.get(key) ?? -Infinity) + this.COMPARE_SPACING_MS - Date.now();
                    if (wait > 0) await delay(Math.min(wait, this.COMPARE_SPACING_MS));
                    this.comparedAt.set(key, Date.now());
                }
                this.waitingConfirmations.delete(key);
                return this.compareWithStore(key);
            });
        this.waitingConfirmations.set(key, next);
        this.confirmations.set(key, next);
        return next.finally(() => {
            if (this.confirmations.get(key) === next) this.confirmations.delete(key);
        });
    }

    // The file is first read without the edition lock, so a check of an unchanged room does not queue behind its edits.
    private async compareWithStore(key: string): Promise<void> {
        const map = this.getGameMap(key);
        const source = map && this.persisted.get(map);
        if (!map || !source) return;
        const seen = fingerprint(await fileSystem.readFileAsString(key, undefined, true));
        if (seen === source.file && !this.pendingPatches.has(map)) return;
        await editionLocks.waitForLock(key, async () => {
            const live = this.getGameMap(key);
            if (!live) return;
            // Without an ETag, a failed save leaves no way to tell our own write, whole or partial, from another
            // writer's. Leave the file to the next save.
            const from = this.persisted.get(live);
            if (from?.pending && !("etag" in from.version)) throw new Error("Save unconfirmed: " + key);
            const version: FileVersion = {};
            const stored = await fileSystem.readFileAsString(key, version, true);
            await this.syncWithStore(key, stored, version);
        });
    }

    /**
     * A directory delete can succeed after the connection is lost. A failed existence check leaves the
     * copy intact, but it must be checked again before any save can recreate the removed file.
     */
    public async recheckRemoval(key: string): Promise<boolean> {
        const map = this.loadedMaps.get(key);
        if (!map) return false;
        this.unconfirmedDeletes.add(map);
        let refused = false;
        const present = await fileSystem.isFile(key, () => (refused = true));
        if (this.loadedMaps.get(key) !== map) return false;
        // A refused read can look the same as a missing file: never drop unsaved edits on its word.
        const unsaved = !present && refused ? this.getUnsavedWam(key) : undefined;
        if (unsaved) await this.keepCopy(key, "unsaved", JSON.stringify(unsaved));
        if (this.loadedMaps.get(key) !== map) return false;
        this.unconfirmedDeletes.delete(map);
        if (!present) this.clearAfterUpload(key);
        return present;
    }

    /**
     * Writes a map to its file now, rather than at the next save, and throws when that fails. Used when a change has to
     * reach several maps together (#1690).
     */
    public async saveMapNow(mapKey: string, onlyIfChanged = false): Promise<void> {
        /* eslint-disable no-await-in-loop -- each attempt depends on what the last one found */
        for (let attempt = 1; ; attempt++) {
            let gameMap = this.getGameMap(mapKey);
            if (!gameMap) {
                throw new Error('Could not find GameMap with key "' + mapKey + '"');
            }
            if (this.unconfirmedDeletes.has(gameMap) && !(await this.recheckRemoval(mapKey))) return;
            if (this.pendingPatches.has(gameMap)) {
                const version: FileVersion = {};
                const stored = await fileSystem.readFileAsString(mapKey, version);
                await this.syncWithStore(mapKey, stored, version);
                gameMap = this.getGameMap(mapKey);
                if (!gameMap) return;
            }
            const previous = this.persisted.get(gameMap);
            if (!previous) throw new Error("Cannot save a map without a known source");
            const unchanged = onlyIfChanged && fingerprint(JSON.stringify(gameMap.getWam())) === previous.loaded;
            // A distrusted file is read even so: a late write can have replaced what this copy last saved.
            if (unchanged && !this.distrusted.has(mapKey)) return;
            WAMFileFormat.parse(gameMap.getWam());
            // A failed S3 response can mean the write succeeded. Verify before adopting a new ETag.
            const conditional = "etag" in previous.version;
            if (this.distrusted.has(mapKey) || (conditional && (previous.pending || !previous.version.etag))) {
                const version: FileVersion = {};
                let stored: string;
                try {
                    stored = await fileSystem.readFileAsString(mapKey, version);
                } catch (error) {
                    if (!(error instanceof FileNotFoundError)) throw error;
                    // Removed by another writer. Do not bring the room's file back; keep what was not saved.
                    await this.keepCopy(mapKey, "unsaved", JSON.stringify(gameMap.getWam()));
                    this.clearAfterUpload(mapKey);
                    throw new Error("Map replaced during save: " + mapKey, { cause: error });
                }
                const current = fingerprint(stored);
                // A disk can leave a file half written, which only writing it again repairs.
                const broken = !conditional && !isJson(stored);
                if (!broken && current !== previous.file && current !== previous.pending) {
                    await this.adoptReplacement(mapKey, gameMap, stored, version);
                    if (this.getGameMap(mapKey) === gameMap) throw new Error("Map replaced during save: " + mapKey);
                    continue;
                }
                if (unchanged && current === previous.file) return;
                this.advanceBase(previous, current);
                previous.version = version;
                previous.file = current;
            }
            const content = JSON.stringify(gameMap.getWam());
            const hash = fingerprint(content);
            if ("etag" in previous.version && previous.pending && previous.file === hash) {
                this.persisted.set(gameMap, { file: hash, loaded: hash, base: content, version: previous.version });
                return;
            }
            previous.loaded = undefined;
            const unsure = { pending: previous.pending, attempted: previous.attempted, earlier: previous.earlier };
            // A late one can still land under this write. A few are enough: each is read back before the next.
            if (previous.pending && previous.attempted && previous.attempted !== content)
                previous.earlier = [...(previous.earlier ?? []), previous.attempted].slice(-3);
            previous.pending = hash;
            previous.attempted = content;
            try {
                await fileSystem.writeStringAsFile(mapKey, content, previous.version);
            } catch (error) {
                // A refused write is not in the file and never will be: merges must not take it for one that may be.
                if (isRefusedOutright(error)) {
                    Object.assign(previous, unsure);
                    // Its version is out of date: the next attempt, even after a failed read, reads the file first.
                    previous.version = { etag: undefined };
                }
                // The caller may have no autosave running (a whole-upload deletion): start one to write the file again.
                this.keepSaving(mapKey);
                // The next turn reads the file, merges what changed and writes again.
                if (attempt < 3 && isWriteConflict(error)) continue;
                throw error;
            }
            this.persisted.set(gameMap, { file: hash, loaded: hash, base: content, version: previous.version });
            return;
        }
        /* eslint-enable no-await-in-loop */
    }

    /** Only used at shutdown. Give each map its own retry loop so one slow store cannot block the others. */
    public async flushLoadedMaps(): Promise<void> {
        await Promise.all(this.getLoadedMaps().map((key) => this.flushMap(key)));
    }

    private async flushMap(key: string): Promise<void> {
        this.clearSaveMapInterval(key);
        try {
            await editionLocks.waitForLock(key, async () => {
                // A PUT or PATCH ahead of us in the queue may have replaced and evicted this map.
                if (!this.loadedMaps.has(key)) return;
                try {
                    await this.saveMapNow(key, true);
                } catch (error) {
                    // No retry can save it there, or the file is gone: keep the edits beside it.
                    if (!(error instanceof UnsafeUpdateError || error instanceof FileNotFoundError)) throw error;
                    console.error(`Failed to flush ${key} on shutdown.`, error);
                    Sentry.captureException(error);
                    await this.keepUnsaved(key);
                }
            });
        } catch (error) {
            console.error(`Failed to flush ${key} on shutdown. Retrying.`, error);
            Sentry.captureException(error);
            await delay(500);
            return this.flushMap(key);
        }
    }

    public getCommandsNewerThan(mapKey: string, commandId: string | undefined): EditMapCommandMessage[] {
        // shouldn't we just apply every command on this list to the new client?
        const queue = this.loadedMapsCommandsQueue.get(mapKey);
        if (queue) {
            if (commandId === undefined) {
                return queue;
            }
            const commandIndex = queue.findIndex((command) => command.id === commandId);
            if (commandIndex === -1) {
                // Most of the time, the last command id of the map will not be part of the queue
                // This is always true unless the last change was done less that 30 seconds ago.
                // In this case, let's apply the whole queue. A reader of another writer's file is the exception: what
                // that file was built on must not be applied again, as it would undo what they did.
                const merged = this.mergedWith.get(mapKey);
                if (merged?.theirs !== commandId) return queue;
                return queue.slice(queue.findIndex((command) => command.id === merged.seen) + 1);
            }
            return queue.slice(commandIndex + 1);
        }
        return [];
    }

    public async getOrLoadGameMap(key: string): Promise<GameMap> {
        const loaded = this.getGameMap(key);
        if (loaded && this.pendingPatches.has(loaded)) {
            const version: FileVersion = {};
            const stored = await fileSystem.readFileAsString(key, version);
            await this.syncWithStore(key, stored, version);
        }
        let gameMap = this.getGameMap(key);
        if (!gameMap) {
            gameMap = await this.loadWAMToMemory(key);
        }
        return gameMap;
    }

    /**
     * The map as edits see it when it is in memory, else read from its file without keeping it: the copy in memory
     * would go out of date if another map-storage changed the file. For looking, not for changing.
     */
    public async readGameMap(key: string): Promise<GameMap> {
        const loaded = this.getGameMap(key);
        if (loaded) {
            // Whole-upload deletion checks edit rights with this read, before it loads copies
            // for mutation. A pending PATCH could have revoked those rights. Wait for the
            // locked reconciliation before allowing a fresh check against the selected file.
            if (this.pendingPatches.has(loaded))
                throw new Error("Map change unconfirmed. Retry after synchronization.");
            return loaded;
        }
        const wam = WAMFileFormat.parse(JSON.parse(await fileSystem.readFileAsString(key)));
        return new GameMap(this.getMockITiledMap(), wam);
    }

    /** The room as its file has it now, whatever this process holds in memory. */
    public async readStoredGameMap(key: string): Promise<GameMap> {
        const wam = WAMFileFormat.parse(wamFileMigration.migrate(JSON.parse(await fileSystem.readFileAsString(key))));
        return new GameMap(this.getMockITiledMap(), wam);
    }

    /** Loads the room and merges into it what another writer put in its file. Under the edition lock. */
    public async loadLatest(key: string): Promise<void> {
        await this.getOrLoadGameMap(key);
        const version: FileVersion = {};
        const stored = await fileSystem.readFileAsString(key, version);
        await this.syncWithStore(key, stored, version);
    }

    public getGameMap(key: string): GameMap | undefined {
        return this.loadedMaps.get(key);
    }

    /** Only pending edits take precedence over the raw file. A clean, migrated copy can lack fields. */
    public getUnsavedWam(key: string, stored?: string): WAMFileFormat | undefined {
        const map = this.getGameMap(key);
        if (!map) return;
        const wam = map.getWam();
        const previous = this.persisted.get(map);
        if (!wam || previous?.loaded === fingerprint(JSON.stringify(wam))) return;
        if (stored !== undefined) {
            const hash = fingerprint(stored);
            if (previous?.file !== hash && previous?.pending !== hash)
                throw new Error("Map replaced during edit: " + key);
        }
        return wam;
    }

    public getLoadedMaps(): string[] {
        return Array.from(this.loadedMaps.keys());
    }

    public async loadWAMToMemory(key: string): Promise<GameMap> {
        const version: FileVersion = {};
        const file = await fileSystem.readFileAsString(key, version);
        // Same reading as the game's: an old setting the game no longer supports (Jitsi, #1688) is dropped here too,
        // so the next save writes the map without it.
        const wam = wamFileMigration.migrate(JSON.parse(file));

        const gameMap = new GameMap(this.getMockITiledMap(), wam);
        const base = JSON.stringify(gameMap.getWam());
        this.persisted.set(gameMap, { file: fingerprint(file), loaded: fingerprint(base), base, version });
        this.checkedAt.set(gameMap, Date.now());
        this.loadedMaps.set(key, gameMap);

        return gameMap;
    }

    public clearAfterUpload(key: string): void {
        console.info(`[${new Date().toISOString()}] UPLOAD/DELETE DETECTED. CLEAR CACHE FOR: ${key}`);
        this.loadedMaps.delete(key);
        this.loadedMapsCommandsQueue.delete(key);
        this.mergedWith.delete(key);
        this.clearSaveMapInterval(key);
    }

    /** The back server may relay a notification after the new file has already been loaded and edited. */
    public async clearAfterUploadNotification(key: string): Promise<void> {
        await editionLocks.waitForLock(key, async () => {
            const map = this.getGameMap(key);
            if (map) {
                const previous = this.persisted.get(map);
                if (previous && this.getUnsavedWam(key)) {
                    try {
                        const version: FileVersion = {};
                        const stored = await fileSystem.readFileAsString(key, version);
                        const current = fingerprint(stored);
                        this.advanceBase(previous, current);
                        if (previous.file === current || previous.pending === current) return;
                        // A shared store can have other writers, and the file is still there: merge it into the
                        // unsaved edits, as the next save would, instead of taking them out of the room.
                        if ("etag" in version) {
                            await this.syncWithStore(key, stored, version);
                            return;
                        }
                    } catch (error) {
                        if (!(error instanceof FileNotFoundError)) throw error;
                    }
                }
            }
            const unsaved = this.getUnsavedWam(key);
            if (unsaved) await this.keepCopy(key, "unsaved", JSON.stringify(unsaved));
            this.clearAfterUpload(key);
        });
    }

    public addCommandToQueue(mapKey: string, message: EditMapCommandMessage): void {
        let queue = this.loadedMapsCommandsQueue.get(mapKey);
        if (queue === undefined) {
            queue = [];
            this.loadedMapsCommandsQueue.set(mapKey, queue);
        }
        queue.push(message);
        this.setCommandDeletionTimeout(mapKey, message.id);
        this.loadedMaps.get(mapKey)?.updateLastCommandIdProperty(message.id);
    }

    private getMockITiledMap(): ITiledMap {
        return {
            layers: [],
            tiledversion: "",
            tilesets: [],
            type: "map",
        };
    }

    private clearSaveMapInterval(key: string): boolean {
        const interval = this.saveMapIntervals.get(key);
        if (interval) {
            clearInterval(interval);
            this.saveMapIntervals.delete(key);
            this.mapLastChangeTimestamp.delete(key);
            return true;
        }
        return false;
    }

    private setCommandDeletionTimeout(mapKey: string, commandId: string): void {
        setTimeout(() => {
            const queue = this.loadedMapsCommandsQueue.get(mapKey);
            if (!queue || queue.length === 0) {
                return;
            }
            if (queue[0].id === commandId) {
                queue.splice(0, 1);
            } else {
                console.error(
                    `[${new Date().toISOString()}] Command with id ${commandId} that is scheduled from removal in the queue is not the first command. This should never happen (unless the queue was purged and recreated within 30 seconds... unlikely.`
                );
            }
        }, this.COMMAND_TIME_IN_QUEUE_MS);
    }

    private keepSaving(key: string): void {
        this.mapLastChangeTimestamp.set(key, Date.now());
        if (!this.saveMapIntervals.has(key)) this.startSavingMapInterval(key, this.AUTO_SAVE_INTERVAL_MS);
    }

    private startSavingMapInterval(key: string, intervalMS: number): void {
        let saving = false;
        const interval = setInterval(() => {
            if (saving) return;
            saving = true;
            editionLocks
                .waitForLock(key, async () => {
                    if (this.saveMapIntervals.get(key) !== interval) return;
                    await this.saveMapNow(key, true);
                    const lastChange = this.mapLastChangeTimestamp.get(key);
                    if (lastChange !== undefined && lastChange + this.NO_CHANGE_DETECTED_MS < Date.now()) {
                        this.clearSaveMapInterval(key);
                    }
                })
                .catch((error) => {
                    console.error(`Autosave failed for ${key}. Retrying on the next interval.`, error);
                    Sentry.captureException(error);
                })
                .finally(() => {
                    saving = false;
                });
        }, intervalMS);
        this.saveMapIntervals.set(key, interval);
    }
}

export const mapsManager = new MapsManager();
