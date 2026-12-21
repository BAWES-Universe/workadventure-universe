import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Command } from "@workadventure/map-editor";
import { GameMap, WAMFileFormat } from "@workadventure/map-editor";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import type { EditMapCommandMessage } from "@workadventure/messages";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import * as Sentry from "@sentry/node";
import { fileSystem } from "./fileSystem";
import { MapListService } from "./Services/MapListService";
import { WebHookService } from "./Services/WebHookService";
import { WEB_HOOK_URL } from "./Enum/EnvironmentVariable";
import { editionLocks } from "./Services/EditionLocks";
import { FileNotFoundError } from "./Upload/FileNotFoundError";
import type { FileVersion } from "./Upload/FileSystemInterface";

function fingerprint(content: string): string {
    return createHash("sha256").update(content).digest("hex");
}

class MapsManager {
    private loadedMaps: Map<string, GameMap>;
    private loadedMapsCommandsQueue: Map<string, EditMapCommandMessage[]>;
    // Loading may migrate the file. Remember both versions without keeping another copy of every map.
    private readonly persisted = new WeakMap<
        GameMap,
        { file: string; loaded?: string; pending?: string; version: FileVersion }
    >();
    private readonly unconfirmedDeletes = new WeakSet<GameMap>();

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
            return this.getUnsavedWam(key);
        });
    }

    public async executeCommand(mapKey: string, domain: string, command: Command): Promise<void> {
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
            this.mapListService
                .updateWAMFileInCache(domain, mapKey.replace(domain, ""), wamFile)
                .catch((e) => console.error(e));
        }
    }

    /**
     * A directory delete can succeed after the connection is lost. A failed existence check leaves the
     * copy intact, but it must be checked again before any save can recreate the removed file.
     */
    public async recheckRemoval(key: string): Promise<boolean> {
        const map = this.loadedMaps.get(key);
        if (!map) return false;
        this.unconfirmedDeletes.add(map);
        const present = await fileSystem.isFile(key);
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
        const gameMap = this.getGameMap(mapKey);
        if (!gameMap) {
            throw new Error('Could not find GameMap with key "' + mapKey + '"');
        }
        if (this.unconfirmedDeletes.has(gameMap) && !(await this.recheckRemoval(mapKey))) return;
        const content = JSON.stringify(gameMap.getWam());
        const hash = fingerprint(content);
        const previous = this.persisted.get(gameMap);
        if (!previous) throw new Error("Cannot save a map without a known source");
        if (onlyIfChanged && hash === previous.loaded) return;
        WAMFileFormat.parse(gameMap.getWam());
        // A failed S3 response can mean the write succeeded. Verify before adopting a new ETag.
        // Never retry an old edit against an unrelated replacement from another process.
        if (previous.pending && "etag" in previous.version) {
            const version: FileVersion = {};
            const current = fingerprint(await fileSystem.readFileAsString(mapKey, version));
            if (current !== previous.file && current !== previous.pending)
                throw new Error("Map replaced during save: " + mapKey);
            previous.version = version;
            previous.file = current;
            if (current === hash) {
                this.persisted.set(gameMap, { file: hash, loaded: hash, version });
                return;
            }
        }
        previous.loaded = undefined;
        previous.pending = hash;
        await fileSystem.writeStringAsFile(mapKey, content, previous.version);
        this.persisted.set(gameMap, { file: hash, loaded: hash, version: previous.version });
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
                if (this.loadedMaps.has(key)) await this.saveMapNow(key, true);
            });
        } catch (error) {
            console.error(`Failed to flush ${key} on shutdown. Retrying.`, error);
            Sentry.captureException(error);
            await delay(1000);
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
                // In this case, let's apply the whole queue.
                return queue;
            }
            return queue.slice(commandIndex + 1);
        }
        return [];
    }

    public async getOrLoadGameMap(key: string): Promise<GameMap> {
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
            return loaded;
        }
        const wam = WAMFileFormat.parse(JSON.parse(await fileSystem.readFileAsString(key)));
        return new GameMap(this.getMockITiledMap(), wam);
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
        this.persisted.set(gameMap, {
            file: fingerprint(file),
            loaded: fingerprint(JSON.stringify(gameMap.getWam())),
            version,
        });
        this.loadedMaps.set(key, gameMap);

        return gameMap;
    }

    public clearAfterUpload(key: string): void {
        console.info(`[${new Date().toISOString()}] UPLOAD/DELETE DETECTED. CLEAR CACHE FOR: ${key}`);
        this.loadedMaps.delete(key);
        this.loadedMapsCommandsQueue.delete(key);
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
                        const current = fingerprint(await fileSystem.readFileAsString(key));
                        if (previous.file === current || previous.pending === current) return;
                    } catch (error) {
                        if (!(error instanceof FileNotFoundError)) throw error;
                    }
                }
            }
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
