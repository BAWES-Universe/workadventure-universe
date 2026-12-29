import * as fs from "fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z, ZodError } from "zod";
import type { Express, Request } from "express";
import multer from "multer";
import type { LimitFunction } from "p-limit";
import pLimit from "p-limit";
import archiver from "archiver";
import * as unzipper from "unzipper";
import * as jsonpatch from "fast-json-patch";
import type { OrganizedErrors } from "@workadventure/map-editor/src/GameMap/MapValidator";
import { MapValidator } from "@workadventure/map-editor/src/GameMap/MapValidator";
import { WAMFileFormat } from "@workadventure/map-editor";
import { ZipFileFetcher } from "@workadventure/map-editor/src/GameMap/Validator/ZipFileFetcher";
import { HttpFileFetcher } from "@workadventure/map-editor/src/GameMap/Validator/HttpFileFetcher";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import type { Operation } from "fast-json-patch";
import { generateErrorMessage } from "zod-error";
import * as Sentry from "@sentry/node";
import bodyParser from "body-parser";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import axios from "axios";
import { mapPath, mapPathUsingDomain, storageDomain } from "../Services/PathMapper";
import { atOrBelow, editionLocks, withDirectoryChange } from "../Services/EditionLocks";
import { hasS3Bucket } from "../Services/S3Client";
import {
    ENTITY_COLLECTION_URLS,
    MAX_UNCOMPRESSED_SIZE,
    PATH_PREFIX,
    WAM_TEMPLATE_URL,
} from "../Enum/EnvironmentVariable";
import { passportAuthenticator } from "../Services/Authentication";
import { uploadDetector } from "../Services/UploadDetector";
import { MapListService } from "../Services/MapListService";
import { mapsManager } from "../MapsManager";
import { overlayWam } from "../Services/WamMerge";
import { _axios } from "../Services/axiosInstance";
import type { FileSystemInterface, FileVersion } from "./FileSystemInterface";
import { FileNotFoundError } from "./FileNotFoundError";
import { isRefusedOutright } from "./WriteConflict";
import { isRecoveryCopy, recoveryCopyNamedByContent } from "./RecoveryCopy";
import { DiskFileSystem } from "./DiskFileSystem";
import { stoppedUploadMessage } from "./StoppedUpload";
import type { StoppedUpload } from "./StoppedUpload";

const limit = pLimit(10);

const RECOVERY_COPY_REFUSAL = "Recovery copies cannot be changed.";

function applyDirtyWamToStored(stored: string, dirty: WAMFileFormat): WAMFileFormat {
    const raw = JSON.parse(stored) as WAMFileFormat;
    const known = WAMFileFormat.parse(wamFileMigration.migrate(JSON.parse(stored)));
    return overlayWam(known, dirty, raw);
}

function isJson(content: string): boolean {
    try {
        JSON.parse(content);
        return true;
    } catch {
        return false;
    }
}

function directoryRoot(key: string) {
    return hasS3Bucket() ? key : path.posix.normalize("/" + key).slice(1);
}

const upload = multer({
    storage: multer.diskStorage({}),
    limits: {
        fileSize: MAX_UNCOMPRESSED_SIZE, // The compressed size cannot be bigger than the uncompressed size so it is safe to put this limit.
    },
});

/** The same JSON, ending in blanks that spell out a random number. */
function markedAsOwn(json: string): string {
    const bits = [...randomBytes(8)].map((byte) => byte.toString(2).padStart(8, "0")).join("");
    return `${json.trimEnd()}\n${bits.replace(/0/g, " ").replace(/1/g, "\t")}\n`;
}

/** A room's lock, taken from inside a change of its folder: the ordinary wait for it would wait for that change. */
async function lockInFolderChange(key: string, run: () => Promise<void>): Promise<void> {
    const release = await editionLocks.hold(key);
    await release(run);
}

export class UploadController {
    // When to look again for a write that had not shown up: see announceIfItLands.
    public static lateWriteChecksMs = [30_000, 300_000];
    // How long a map switch waits for the map list before it is answered.
    public static listWaitMs = 1_000;
    // The writes still being watched for. A later write that succeeds ends the watch.
    private readonly lateWrites = new Map<string, symbol>();

    /**
     * A map containing a limiter. For a given directory, one cannot upload if another upload is in process.
     * This is not perfect (because we should actually forbid an upload on "/" if "/foo" is being uploaded), but it's
     * already a start of a check.
     */
    private uploadLimiter: Map<string, LimitFunction>;

    constructor(private app: Express, private fileSystem: FileSystemInterface, private mapListService: MapListService) {
        this.uploadLimiter = new Map<string, LimitFunction>();
        this.index();
        this.postUpload();
        this.putUpload();
        this.getDownload();
        this.move();
        this.copy();
        this.deleteFile();
        this.getMaps();
        this.patch();
    }

    private index() {
        this.app.get("/", passportAuthenticator, (req, res) => {
            res.redirect(`${process.env.PATH_PREFIX || ""}/ui/`);
        });
    }

    private postUpload() {
        this.app.post("/upload", passportAuthenticator, upload.single("file"), (req, res, next) => {
            (async () => {
                // Make sure a file was uploaded
                if (!req.file) {
                    res.status(400).send("No file was uploaded.");
                    return;
                }

                // Get the uploaded file
                const zipFile = req.file;

                const Body = z.object({
                    directory: z.string().optional(),
                });

                const directory = Body.parse(req.body).directory || "";

                if (directory.includes("..")) {
                    // Attempt to override filesystem. That's a hack!
                    res.status(400).send("Invalid directory");
                    return;
                }

                // Let's explicitly forbid 2 uploads from running at the same time using a p-limit of 1.
                // Uploads will be serialized.
                const virtualDirectory = mapPath(directory, req);
                let limiter = this.uploadLimiter.get(virtualDirectory);
                if (limiter === undefined) {
                    limiter = pLimit(1);
                    this.uploadLimiter.set(virtualDirectory, limiter);
                }

                await limiter(async () => {
                    // Read the contents of the ZIP archive
                    const zipDirectory = await unzipper.Open.file(zipFile.path);
                    const zipEntries = zipDirectory.files.filter(
                        (zipEntry) => zipEntry.type !== "Directory" && this.filterFile(zipEntry.path)
                    );

                    let totalSize = 0;
                    for (const zipEntry of zipEntries) {
                        totalSize += zipEntry.uncompressedSize;
                    }

                    const availableFiles = zipEntries.map((entry) => entry.path);

                    if (totalSize > MAX_UNCOMPRESSED_SIZE) {
                        res.status(413).send(
                            `File too large. Unzipped files should be less than ${MAX_UNCOMPRESSED_SIZE} bytes.`
                        );
                        return;
                    }

                    const errors: { [key: string]: Partial<OrganizedErrors> } = {};
                    const wamContents = new Map<string, string>();

                    for (const zipEntry of zipEntries) {
                        // Let's validate the archive
                        const zipFileFetcher = new ZipFileFetcher(zipEntry.path, availableFiles);

                        const mapValidator = new MapValidator("error", zipFileFetcher);

                        const extension = path.extname(zipEntry.path);
                        if (extension === ".json") {
                            // Get the content of the file as a string
                            // We handle one zip entry at a time on purpose
                            // eslint-disable-next-line no-await-in-loop
                            const buffer = await zipEntry.buffer();
                            const content = buffer.toString("utf-8");

                            if (mapValidator.doesStringLooksLikeMap(content)) {
                                // We forbid Maps in JSON format.
                                errors[zipEntry.path] = {
                                    map: [
                                        {
                                            type: "error",
                                            message:
                                                'Invalid file extension. Maps should end with the ".tmj" extension.',
                                            details: "",
                                        },
                                    ],
                                };
                                continue;
                            }
                        }

                        if (extension === ".wam") {
                            // Get the content of the file as a string
                            // We handle one zip entry at a time on purpose
                            // eslint-disable-next-line no-await-in-loop
                            const buffer = await zipEntry.buffer();
                            const content = buffer.toString("utf-8");

                            const result = mapValidator.validateWAMFile(content);
                            if (!result.ok) {
                                errors[zipEntry.path] = {
                                    map: [
                                        {
                                            type: "error",
                                            message: "Invalid WAM file format.",
                                            details: generateErrorMessage(result.error.issues ?? []),
                                        },
                                    ],
                                };
                            } else {
                                wamContents.set(zipEntry.path, content);
                            }
                            continue;
                        }

                        if (extension !== ".tmj") {
                            continue;
                        }

                        // Get the content of the file as a string
                        // We handle one zip entry at a time on purpose
                        // eslint-disable-next-line no-await-in-loop
                        const buffer = await zipEntry.buffer();
                        const content = buffer.toString("utf-8");

                        // eslint-disable-next-line no-await-in-loop
                        const result = await mapValidator.validateStringMap(content);
                        if (!result.ok) {
                            errors[zipEntry.path] = result.error;
                        }
                    }

                    if (Object.keys(errors).length > 0) {
                        res.status(400).json(errors);
                        return;
                    }

                    // As the listing names them: an entry can be stored as "/map.wam".
                    const listedName = (entryPath: string) => path.posix.join("/", entryPath).slice(1);
                    const filesPathsFromZip = zipEntries.map((zipEntry) => listedName(zipEntry.path));

                    const wamFilesNames = zipEntries
                        .filter((zipEntry) => zipEntry.path.includes(".wam"))
                        .map((zipEntry) => path.parse(zipEntry.path).name);

                    // Rooms that do not exist yet, supplied or to be generated, are only ever created. Find out
                    // whether that can be trusted before anything is deleted, and under the directory's lock, so
                    // that nothing under it changes between this look and the removal.
                    const newWams = new Set<string>();
                    // Rooms this ZIP replaces: locked from here until written, so that no edit comes between.
                    const held = new Map<string, Awaited<ReturnType<typeof editionLocks.hold>>>();
                    const releaseHeld = async () => {
                        const releases = [...held.values()].map((release) => release(() => Promise.resolve()));
                        held.clear();
                        await Promise.all(releases);
                    };
                    const findNewWams = async () => {
                        const replaced = new Set<string>();
                        for (const zipEntry of zipEntries) {
                            const { ext, name } = path.parse(zipEntry.path);
                            if (ext !== ".wam" && (ext !== ".tmj" || wamFilesNames.includes(name))) continue;
                            const key = mapPath(path.join(directory, zipEntry.path), req);
                            const wamPath = key.replace(/\.tmj$/, ".wam");
                            // eslint-disable-next-line no-await-in-loop
                            if (!(await this.fileSystem.isFile(wamPath))) newWams.add(wamPath);
                            else if (ext === ".wam") replaced.add(wamPath);
                        }
                        if (newWams.size > 0) await this.fileSystem.assertCanCreate([...newWams.keys()][0]);
                        if (replaced.size > 0) await this.fileSystem.assertCanUpdate([...replaced][0]);
                        // In one order, as every holder of several rooms takes them.
                        for (const key of [...replaced].sort()) {
                            // eslint-disable-next-line no-await-in-loop
                            held.set(key, await editionLocks.hold(key));
                            // Kept now: if that fails, nothing has been removed or replaced yet.
                            // eslint-disable-next-line no-await-in-loop
                            await mapsManager.keepUnsaved(key);
                        }
                    };

                    const wamToPurge: string[] = [];
                    // The rooms written here are listed all together at the end: until then a stopping process
                    // notes them in the list.
                    let listed = () => {};
                    const untilListed = new Promise<void>((resolve) => {
                        listed = resolve;
                    });
                    const writingRoom = (entryPath: string) =>
                        void this.mapListService.whileWriting(
                            storageDomain(req),
                            path.join(directory, entryPath),
                            () => untilListed
                        );
                    const urlOf = (entryPath: string) => `${req.protocol}://${req.hostname}${directory}/${entryPath}`;
                    const suppliedWam = (entryPath: string) => {
                        const content = wamContents.get(entryPath);
                        if (content === undefined) throw new Error(`Validated WAM missing: ${entryPath}`);
                        return content;
                    };

                    // What this upload really does, for the answer if it stops part way.
                    const done: StoppedUpload = { rooms: [], changed: new Set(), removed: new Set(), unsure: false };
                    // A disk write lands whole or not at all. On S3 only an outright refusal proves it did not land.
                    const atomic = this.fileSystem instanceof DiskFileSystem;
                    const failedOn = (name: string, error: unknown) => {
                        done.failed ??= name;
                        if (!atomic && !isRefusedOutright(error)) done.unsure = true;
                    };
                    /** Writes one entry, and notes what became of it. `write` says false where it wrote nothing. */
                    const noting = async (name: string, write: () => Promise<boolean>) => {
                        try {
                            if (await write()) done.changed.add(name);
                        } catch (error) {
                            failedOn(name, error);
                            throw error;
                        }
                    };
                    // Files the folder does not have yet go in first: nothing names them until the rooms do. So a server
                    // that stops never leaves a room naming a file that is not there.
                    // A failed upload leaves them: on a shared store another upload can have written those names since.
                    const added = new Set<string>();
                    const addNewFiles = async () => {
                        const root = directoryRoot(virtualDirectory);
                        const folder = root && !root.endsWith("/") ? root + "/" : root;
                        const existing = new Set(await this.fileSystem.listFiles(folder));
                        const writes = zipEntries.map(async (zipEntry) => {
                            const key = mapPath(path.join(directory, zipEntry.path), req);
                            if (path.extname(key) === ".wam" || isRecoveryCopy(key)) return;
                            if (existing.has(listedName(zipEntry.path))) return;
                            await noting(listedName(zipEntry.path), async () => {
                                try {
                                    await this.fileSystem.writeFile(zipEntry, key);
                                    added.add(key);
                                    return true;
                                } catch (error) {
                                    // Where an old file has the name of a new folder, it goes in once the old one is out.
                                    const code = (error as NodeJS.ErrnoException).code ?? "";
                                    if (!["ENOTDIR", "EEXIST", "EISDIR"].includes(code)) throw error;
                                    return false;
                                }
                            });
                        });
                        // Every write is over before the folder is let go.
                        const failed = (await Promise.allSettled(writes)).find(
                            (outcome) => outcome.status === "rejected"
                        );
                        if (failed) throw failed.reason;
                    };
                    // Rooms that exist are replaced next, while the files they named are all still there: a store that
                    // refuses one, because another map-storage changed the room meanwhile, leaves the folder as it was.
                    type Replaced = {
                        key: string;
                        name: string;
                        wamUrl: string;
                        previous: string;
                        content: string;
                        unsure: boolean;
                        copy: string;
                        dropCopy: () => Promise<void>;
                    };
                    const dropCopy = (room: Replaced) =>
                        room.dropCopy().catch((error) => {
                            console.warn(`[${new Date().toISOString()}] Could not remove a copy of ${room.key}`, error);
                        });
                    const replacedRooms: Replaced[] = [];
                    // Whether putting a room back found this upload's write in the file. No entry: it could not look.
                    const foundOurs = new Map<Replaced, boolean>();
                    const replaceRooms = async () => {
                        for (const zipEntry of zipEntries) {
                            const key = mapPath(path.join(directory, zipEntry.path), req);
                            if (path.extname(key) !== ".wam" || newWams.has(key)) continue;
                            // Bytes no other upload writes: putting a room back can never undo another upload of the
                            // same ZIP, here or on another map-storage.
                            const content = markedAsOwn(suppliedWam(zipEntry.path));
                            const wamUrl = urlOf(zipEntry.path);
                            writingRoom(zipEntry.path);
                            // Deleted since it was looked at: the deletion stands. Another map-storage can also
                            // delete or move it after this read, so the write names the version read here, and the
                            // store refuses it then.
                            const version: FileVersion = {};
                            // eslint-disable-next-line no-await-in-loop
                            const previous = await this.fileSystem
                                .readFileAsString(key, version)
                                .catch((error: unknown) => {
                                    if (!(error instanceof FileNotFoundError)) throw error;
                                    throw new Error(`${key} was removed during the upload`, { cause: error });
                                });
                            // Noted before the write: one whose outcome is never learnt is put back too. With what
                            // people had changed and not saved yet, which the write takes out of the room.
                            // eslint-disable-next-line no-await-in-loop
                            const before = await mapsManager.withUnsaved(key, previous);
                            // Kept in the store until the upload can no longer be undone: putting it back can fail,
                            // and the server can stop. Where it cannot be kept, the room is not replaced.
                            // eslint-disable-next-line no-await-in-loop
                            const kept = await mapsManager.keepWhileReplacing(key, before);
                            const room: Replaced = {
                                key,
                                name: listedName(zipEntry.path),
                                wamUrl,
                                previous: before,
                                content,
                                unsure: false,
                                copy: kept.copy,
                                dropCopy: kept.drop,
                            };
                            replacedRooms.push(room);
                            // eslint-disable-next-line no-await-in-loop
                            await this.writeWamReplacement(
                                key,
                                content,
                                storageDomain(req),
                                () => this.announceReplacement(wamUrl, storageDomain(req), key),
                                version
                            ).catch(async (error: unknown) => {
                                // A write refused at once is never in the file; any other failed one can have landed
                                // or still land.
                                done.failed ??= room.name;
                                if (isRefusedOutright(error)) {
                                    replacedRooms.pop();
                                    await dropCopy(room);
                                } else room.unsure = true;
                                throw error;
                            });
                            wamToPurge.push(wamUrl);
                        }
                    };
                    /** Writes the earlier file back over our own write, and says whether it was there to write over. */
                    const putBack = async (room: Replaced) => {
                        const { key, previous, content } = room;
                        const version: FileVersion = {};
                        try {
                            // Only over our own write: what someone else put there since stays.
                            const ours = (await this.fileSystem.readFileAsString(key, version)) === content;
                            foundOurs.set(room, ours);
                            if (!ours) return false;
                            await this.fileSystem.writeStringAsFile(key, previous, version);
                            mapsManager.clearAfterUpload(key);
                            return true;
                        } catch (error) {
                            console.error(`[${new Date().toISOString()}] Could not put ${key} back`, error);
                            Sentry.captureException(error);
                            return false;
                        }
                    };
                    /** Puts back the rooms replaced by an upload that could not go on. */
                    const restoreRooms = async () => {
                        for (const room of replacedRooms.reverse()) {
                            const { key, wamUrl, content } = room;
                            const announce = () => this.announceReplacement(wamUrl, storageDomain(req), key);
                            // eslint-disable-next-line no-await-in-loop
                            const back = await putBack(room);
                            // eslint-disable-next-line no-await-in-loop
                            if (back) await dropCopy(room);
                            else {
                                const found = foundOurs.get(room);
                                if (!room.unsure || found) done.rooms.push(room);
                                // A write of unknown outcome can still land, or still be put back.
                                if (room.unsure && !(atomic && found === false)) done.unsure = true;
                            }
                            if (!back && room.unsure) {
                                // Our write can still land: it is put back then.
                                const later = () => {
                                    editionLocks
                                        .waitForLock(key, async () => {
                                            await putBack(room);
                                        })
                                        .then(announce)
                                        .catch((error) => Sentry.captureException(error));
                                };
                                this.announceIfItLands(key, content, undefined, later, true);
                            }
                            announce();
                        }
                    };

                    const copiesLeftUnchanged: string[] = [];
                    const copiesRenamed: string[] = [];
                    let failed: PromiseRejectedResult | undefined;
                    // Still inside the change of the folder, so that nothing is deleted from under what was staged. It
                    // never throws: what was replaced stays replaced.
                    const publish = async () => {
                        const promises: Promise<void>[] = [];
                        // Iterate over the entries in the ZIP archive
                        for (const zipEntry of zipEntries) {
                            const key = mapPath(path.join(directory, zipEntry.path), req);
                            if (path.extname(key) === ".wam") {
                                // One that existed was replaced above.
                                if (!newWams.has(key)) continue;
                                const wamUrl = urlOf(zipEntry.path);
                                writingRoom(zipEntry.path);
                                promises.push(
                                    lockInFolderChange(key, async () => {
                                        // Replaced on purpose, but a failed upload must not lose what was not saved.
                                        await mapsManager.keepUnsaved(key);
                                        await noting(listedName(zipEntry.path), () =>
                                            this.createWam(key, suppliedWam(zipEntry.path), () =>
                                                this.announceReplacement(wamUrl, storageDomain(req), key)
                                            )
                                        );
                                        if (!done.changed.has(listedName(zipEntry.path))) {
                                            done.failed ??= listedName(zipEntry.path);
                                            throw new Error(`Another writer created ${key} during the upload`);
                                        }
                                        wamToPurge.push(wamUrl);
                                    })
                                );
                            } else if (isRecoveryCopy(key)) {
                                // A kept copy can be the only one of an edit: a ZIP can put a missing one back, never
                                // change one.
                                promises.push(
                                    noting(listedName(zipEntry.path), async () => {
                                        let wrote = false;
                                        const heldAs = await this.restoreRecoveryCopy(key, zipEntry, () => {
                                            wrote = true;
                                        });
                                        if (heldAs === undefined) copiesLeftUnchanged.push(zipEntry.path);
                                        else if (heldAs !== key)
                                            copiesRenamed.push(`${zipEntry.path} as ${path.basename(heldAs)}`);
                                        return wrote;
                                    })
                                );
                            } else {
                                if (!added.has(key))
                                    promises.push(
                                        noting(listedName(zipEntry.path), () =>
                                            this.fileSystem.writeFile(zipEntry, key).then(() => true)
                                        )
                                    );
                                const wamPath = key.replace(/\.tmj$/, ".wam");
                                // Never where the ZIP brings the room itself: a blank one, without its access rules,
                                // could take its place if that write failed. And only where there was none: a room
                                // deleted during the upload stays deleted.
                                if (
                                    path.extname(key) === ".tmj" &&
                                    !wamFilesNames.includes(path.parse(zipEntry.path).name) &&
                                    newWams.has(wamPath)
                                ) {
                                    const wamUrl = `${req.protocol}://${req.hostname}${directory}/${zipEntry.path}`;
                                    const domain = storageDomain(req);
                                    writingRoom(zipEntry.path.replace(/\.tmj$/, ".wam"));
                                    promises.push(
                                        noting(listedName(zipEntry.path.replace(/\.tmj$/, ".wam")), () =>
                                            this.createWAMFileIfMissing(key, zipEntry, zipDirectory, () =>
                                                this.announceReplacement(
                                                    wamUrl.replace(".tmj", ".wam"),
                                                    domain,
                                                    wamPath
                                                )
                                            )
                                        )
                                    );
                                }
                            }
                        }

                        failed = (await Promise.allSettled(promises)).find(
                            (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected"
                        );
                    };

                    const answerStopped = (error: unknown) => {
                        console.error(`[${new Date().toISOString()}] ZIP upload stopped part way`, error);
                        // The answer shortens long lists: the log keeps them whole.
                        console.warn(
                            `[${new Date().toISOString()}] What it had changed`,
                            JSON.stringify({ changed: [...done.changed], removed: [...done.removed] })
                        );
                        Sentry.captureException(error);
                        // The address the person used: a proxy's forwarded host before its own, with any port.
                        const host =
                            req.headers["x-forwarded-host"]?.toString().split(",")[0].trim() || req.get("host");
                        const downloadOf = (folder: string) =>
                            `${req.protocol}://${host}${PATH_PREFIX ?? ""}/download?directory=` +
                            encodeURIComponent(path.posix.join("/", directory, folder));
                        res.status(500)
                            .set("X-Content-Type-Options", "nosniff")
                            .type("text/plain")
                            .send(stoppedUploadMessage(done, downloadOf));
                    };
                    let removing = false;
                    const noteRemoved = (key: string) => {
                        const root = directoryRoot(virtualDirectory);
                        const folder = root && !root.endsWith("/") ? root + "/" : root;
                        const name = key.startsWith(folder) ? key.slice(folder.length) : key;
                        if (name !== MapListService.CACHE_NAME) done.removed.add(name);
                    };

                    // Delete all files in the given filesystem (disk or s3) with the exception of some .wam files
                    try {
                        await this.removeDirectory(
                            virtualDirectory,
                            storageDomain(req),
                            filesPathsFromZip,
                            async () => {
                                await findNewWams();
                                await addNewFiles();
                                await replaceRooms();
                                removing = true;
                            },
                            async () => {
                                removing = false;
                                // Past undoing from here.
                                await publish();
                                // Until all of the ZIP is in, a copy can be the one way back to what a room held.
                                if (!failed) await Promise.all(replacedRooms.map(dropCopy));
                                else done.rooms.push(...replacedRooms);
                                if (failed && replacedRooms.length)
                                    console.warn(
                                        `[${new Date().toISOString()}] ZIP upload failed part way. These rooms were replaced, what they held is kept beside them`,
                                        JSON.stringify(replacedRooms.map((room) => room.key))
                                    );
                            },
                            noteRemoved
                        );
                    } catch (error) {
                        // A removal that failed on S3 may have taken files it never reported.
                        if (removing && !atomic) done.unsure = true;
                        await restoreRooms();
                        listed();
                        await releaseHeld();
                        answerStopped(error);
                        return;
                    }
                    await releaseHeld();

                    // No need to close the directory with unzipper
                    // Delete the uploaded ZIP file from the disk
                    fs.unlink(zipFile.path, (err) => {
                        if (err) {
                            console.error(`[${new Date().toISOString()}] Error deleting file:`, err);
                            Sentry.captureException(`Error deleting file: ${JSON.stringify(err)}`);
                        }
                    });
                    for (const wamUrl of wamToPurge) {
                        uploadDetector.refresh(wamUrl).catch((err) => {
                            console.error(`[${new Date().toISOString()}]`, err);
                            Sentry.captureException(err);
                        });
                    }
                    // The rooms that were replaced are announced and listed even when another entry failed.
                    try {
                        await this.mapListService.generateCacheFile(storageDomain(req));
                    } catch (error) {
                        if (!failed) throw error;
                        Sentry.captureException(error);
                    } finally {
                        listed();
                    }
                    if (failed) {
                        answerStopped(failed.reason);
                        return;
                    }

                    const renamed = copiesRenamed.length
                        ? ` Restored under another name: ${copiesRenamed.sort().join(", ")}.`
                        : "";
                    if (copiesLeftUnchanged.length === 0 && !renamed) {
                        res.send("File successfully uploaded.");
                        return;
                    }
                    const names = copiesLeftUnchanged.sort();
                    if (names.length)
                        console.warn(
                            `[${new Date().toISOString()}] ZIP upload left recovery copies unchanged, different ones exist`,
                            JSON.stringify({ directory: virtualDirectory, names })
                        );
                    const unchanged = names.length
                        ? ` Left unchanged, a different recovery copy already exists: ${names.join(", ")}`
                        : "";
                    // The names come from the ZIP: never let a browser read them as HTML.
                    res.type("text/plain").send(`File successfully uploaded.${renamed}${unchanged}`);
                });

                if (limiter.activeCount === 0 && limiter.pendingCount === 0) {
                    this.uploadLimiter.delete(virtualDirectory);
                }
            })().catch((e) => next(e));
        });
    }

    private putUpload() {
        this.app.put(
            "/{*splat}",
            passportAuthenticator,
            upload.single("file"),
            bodyParser.raw({
                inflate: true,
                limit: MAX_UNCOMPRESSED_SIZE,
                type: "application/octet-stream",
            }),
            (req, res, next) => {
                const file = req.file;
                (async () => {
                    // Make sure a file was uploaded
                    if (req.is("multipart/form-data") && !req.file) {
                        res.status(400).send({
                            request: [
                                {
                                    type: "error",
                                    message: "No file was uploaded",
                                    details: "",
                                },
                            ],
                        });
                        return;
                    }

                    const filePath = req.path;

                    if (filePath.includes("..")) {
                        // Attempt to override filesystem. That' a hack!
                        res.status(400).send("Invalid path");
                        return;
                    }

                    // Never silently turn an unsupported precondition into an overwrite.
                    const ifNoneMatch = req.header("if-none-match")?.trim();
                    if (ifNoneMatch !== undefined && ifNoneMatch !== "*") {
                        res.status(400).send('Only "If-None-Match: *" is supported.');
                        return;
                    }

                    const virtualPath = mapPath(filePath, req);
                    if (isRecoveryCopy(virtualPath)) {
                        res.status(403).send(RECOVERY_COPY_REFUSAL);
                        return;
                    }
                    // "map.wam/" would be another key to the store and to the lock, and still count as a room file.
                    if (virtualPath.endsWith("/")) {
                        res.status(400).send("Invalid path");
                        return;
                    }
                    // Share one key with PATCH, editor commands and autosave, including disk aliases such as a//b.
                    const write = () =>
                        editionLocks.waitForLock(virtualPath, async () => {
                            if (file && file.size > MAX_UNCOMPRESSED_SIZE) {
                                res.status(413).send(
                                    `File too large. Files should be less than ${MAX_UNCOMPRESSED_SIZE} bytes.`
                                );
                                return;
                            }

                            // Let's validate the archive
                            const mapValidator = new MapValidator("error", new HttpFileFetcher(req.url));

                            let errors: Partial<OrganizedErrors> = {};

                            let content: string;
                            if (file) {
                                content = await fs.promises.readFile(file.path, "utf8");
                            } else {
                                if (typeof req.body === "object") {
                                    content = JSON.stringify(req.body);
                                } else {
                                    throw new Error(
                                        "Unsupported mime-type. Allowed types are application/json and multipart/form-data."
                                    );
                                }
                            }

                            const extension = path.extname(filePath);
                            let wamFile: WAMFileFormat | undefined;
                            if (extension === ".json" && mapValidator.doesStringLooksLikeMap(content)) {
                                // We forbid Maps in JSON format.
                                errors = {
                                    map: [
                                        {
                                            type: "error",
                                            message:
                                                'Invalid file extension. Maps should end with the ".tmj" extension.',
                                            details: "",
                                        },
                                    ],
                                };
                            } else if (extension === ".wam") {
                                const result = mapValidator.validateWAMFile(content);
                                if (!result.ok) {
                                    errors = {
                                        map: [
                                            {
                                                type: "error",
                                                message: "Invalid WAM file format.",
                                                details: generateErrorMessage(result.error.issues ?? []),
                                            },
                                        ],
                                    };
                                } else {
                                    wamFile = result.value;
                                }
                            } else if (extension === ".tmj") {
                                const result = await mapValidator.validateStringMap(content);
                                if (!result.ok) {
                                    errors = result.error;
                                }
                            }

                            if (Object.keys(errors).length > 0) {
                                res.status(400).json(errors);
                                return;
                            }

                            // TODO: create a "stream" version of this method to avoid loading the whole file in memory
                            if (ifNoneMatch === "*") {
                                const create = () =>
                                    extension === ".wam"
                                        ? this.createWam(
                                              virtualPath,
                                              content,
                                              () =>
                                                  this.announceReplacement(
                                                      this.getFullUrlFromRequest(req),
                                                      storageDomain(req),
                                                      virtualPath
                                                  ),
                                              false
                                          )
                                        : this.fileSystem.writeStringAsFileIfAbsent(virtualPath, content);
                                if ((await mapsManager.hasResidentMap(virtualPath)) || !(await create())) {
                                    // The store's client retries by itself: a file holding exactly this content can be
                                    // the one this request wrote before its reply was lost, and nothing else would list it.
                                    if (
                                        extension === ".wam" &&
                                        (await this.fileSystem.readFileAsString(virtualPath).catch(() => undefined)) ===
                                            content
                                    )
                                        this.queueMapListCheck(storageDomain(req), virtualPath);
                                    res.status(412).send("File already exists.");
                                    return;
                                }
                            } else if (extension === ".wam") {
                                // Replaced on purpose, but edits not saved yet must not be lost.
                                await mapsManager.keepUnsaved(virtualPath);
                                await this.writeWamReplacement(virtualPath, content, storageDomain(req), () =>
                                    this.announceReplacement(
                                        this.getFullUrlFromRequest(req),
                                        storageDomain(req),
                                        virtualPath
                                    )
                                );
                            } else {
                                await this.fileSystem.writeStringAsFile(virtualPath, content);
                            }

                            if (extension === ".wam" && wamFile) {
                                if (ifNoneMatch === "*") mapsManager.clearAfterUpload(virtualPath);
                                uploadDetector.refresh(this.getFullUrlFromRequest(req)).catch((err) => {
                                    console.error(`[${new Date().toISOString()}]`, err);
                                    Sentry.captureException(err);
                                });
                                await this.mapListService.updateWAMFileInCache(storageDomain(req), filePath, wamFile);
                            }

                            res.send("File successfully uploaded.");
                        });
                    // A stopping process lists a room's write, or notes it, before it exits.
                    await (path.extname(filePath) === ".wam"
                        ? this.mapListService.whileWriting(storageDomain(req), filePath, write)
                        : write());
                })()
                    .finally(() => {
                        // Multipart uploads also need cleanup on a refused or failed create.
                        if (file) {
                            fs.unlink(file.path, (error) => {
                                if (error) {
                                    console.error("Error deleting uploaded file:", error);
                                    Sentry.captureException(error);
                                }
                            });
                        }
                    })
                    .catch((e) => {
                        console.error(`[${new Date().toISOString()}]`, e);
                        Sentry.captureException(e);
                        next(e);
                    });
            }
        );
    }

    /**
     * Puts a missing copy back, and returns the key that holds it. Undefined if the copy there is not the same as the
     * ZIP's: it stays as it is.
     */
    private async restoreRecoveryCopy(
        zipKey: string,
        zipEntry: unzipper.File,
        written: () => void
    ): Promise<string | undefined> {
        const content = (await zipEntry.buffer()).toString("utf-8");
        // The name comes from the ZIP and need not follow from the content. Where the store cannot refuse a second
        // write, two uploads under one name could replace each other, so a missing copy is named by what it holds.
        let key = zipKey;
        const refuses = await this.fileSystem.assertCanCreate(zipKey).then(
            () => true,
            () => false
        );
        if (!refuses) {
            const held = await this.fileSystem.readFileAsString(zipKey, undefined, true).catch(() => undefined);
            if (held !== undefined) return held === content ? zipKey : undefined;
            key = recoveryCopyNamedByContent(zipKey, content);
        }
        if (await this.fileSystem.writeStringAsFileIfAbsent(key, content)) {
            written();
            return key;
        }
        // Read only: telling the caller must not write anything, or fail an upload that has already landed.
        const stored = await this.fileSystem.readFileAsString(key, undefined, true).catch(() => undefined);
        return stored === content ? key : undefined;
    }

    /**
     * A WAM write may or may not have landed. Both steps read the file again, so they are right either way: Back
     * reloads the room's rules, and the map list checks this entry.
     */
    private announceReplacement(wamUrl: string, domain: string, key: string): void {
        uploadDetector.refresh(wamUrl).catch((err) => {
            console.error(`[${new Date().toISOString()}]`, err);
            Sentry.captureException(err);
        });
        this.queueMapListCheck(domain, key);
    }

    /** The next read of the map list, or one made shortly, takes this entry from the file again. */
    private queueMapListCheck(domain: string, key: string): void {
        this.mapListService.queueRemovalRepairs(domain, [key]).catch((err) => Sentry.captureException(err));
    }

    /**
     * A request can still land after its reply is lost. Looks again later, and tells Back and the map list of each
     * change from `before` (unknown if the file could not be read), until it shows `attempted` or the looks run out.
     */
    private announceIfItLands(
        key: string,
        attempted: string,
        before: string | undefined,
        announce: () => void,
        onlyAttempted = false
    ): void {
        let seen = before;
        const watch = Symbol(key);
        this.lateWrites.set(key, watch);
        // False once a later write succeeded, or a later lost one took over.
        const watched = () => this.lateWrites.get(key) === watch;
        const look = ([wait, ...later]: number[]) => {
            if (wait === undefined) {
                this.lateWrites.delete(key);
                return;
            }
            const again = () => {
                if (watched()) look(later);
            };
            setTimeout(() => {
                if (!watched()) return;
                this.fileSystem.readFileAsString(key, undefined, true).then((current) => {
                    if (!watched()) return;
                    const news = current !== seen && (!onlyAttempted || current === attempted);
                    seen = current;
                    // Something else can show first: an earlier lost write, or a save over the file.
                    if (current === attempted) this.lateWrites.delete(key);
                    else look(later);
                    if (news) announce();
                }, again);
            }, wait).unref();
        };
        look(UploadController.lateWriteChecksMs);
    }

    /**
     * Creates a room's file, never replacing one: false if one is there already. A create whose reply was lost still
     * counts if the file holds it. `sameIsOurs`: so does a refusal over the very same content, left by an earlier try.
     */
    private async createWam(key: string, content: string, announce: () => void, sameIsOurs = true): Promise<boolean> {
        let failure: Error | undefined;
        let created = false;
        try {
            created = await this.fileSystem.writeStringAsFileIfAbsent(key, content);
        } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error));
        }
        if (!created && !failure && !sameIsOurs) return false;
        if (!created && (await this.fileSystem.readFileAsString(key).catch(() => undefined)) !== content) {
            if (!failure) return false;
            // The request can still land. There was no file, so any file found later is news.
            announce();
            mapsManager.distrustFile(key);
            this.announceIfItLands(key, content, undefined, announce);
            throw failure;
        }
        // An earlier try whose reply was lost needs no more looks.
        this.lateWrites.delete(key);
        mapsManager.clearAfterUpload(key);
        return true;
    }

    private async writeWamReplacement(
        key: string,
        content: string,
        domain: string,
        announce: () => void,
        version?: FileVersion
    ): Promise<void> {
        try {
            await this.fileSystem.writeStringAsFile(key, content, version);
        } catch (writeError) {
            // The store said no to a conditional write at once, so nothing can land later. A refusal of a second send
            // can be about our own first one, which reading the file back tells.
            const refused = version !== undefined && isRefusedOutright(writeError);
            // S3 can commit an overwrite before losing its response. Block the resident editor until
            // the exact attempted bytes can be confirmed, just as for an uncertain PATCH.
            const resident = mapsManager.getGameMap(key);
            if (resident) mapsManager.markPendingPatch(key, content);
            let current: string;
            try {
                current = await this.fileSystem.readFileAsString(key);
            } catch (readError) {
                if (refused && readError instanceof FileNotFoundError) {
                    // The room was removed: there is nothing to watch for, and the copy in memory goes with it.
                    mapsManager.clearAfterUpload(key);
                    throw writeError;
                }
                // In memory: announced once the next look confirms it.
                if (resident) mapsManager.markPendingPatch(key, content, announce);
                else announce();
                // The write can land after that, and an open room nobody edits stops being looked at.
                this.announceIfItLands(key, content, undefined, announce, resident !== undefined);
                mapsManager.distrustFile(key);
                Sentry.captureException(readError);
                throw writeError;
            }
            // Not there, but the request can still land. Marked first: reconciling can throw.
            if (current !== content && !refused) {
                mapsManager.distrustFile(key);
                // A half written file cannot be listed: checking it would fail until someone replaces it.
                if (isJson(current)) this.queueMapListCheck(domain, key);
                // An open room nobody edits stops being looked at, as a closed one is.
                this.announceIfItLands(key, content, current, announce, resident !== undefined);
            }
            if (resident) mapsManager.reconcilePendingPatch(key, current);
            if (current !== content) throw writeError;
            return;
        }
        this.lateWrites.delete(key);
        mapsManager.clearAfterUpload(key);
    }

    // Deferred confirmation must not keep the HTTP request or response alive.
    private patchNotifications(wamUrl: string, domain: string, filePath: string, wam: WAMFileFormat) {
        const notify = () => {
            uploadDetector.refresh(wamUrl).catch((err) => {
                console.error(`[${new Date().toISOString()}]`, err);
                Sentry.captureException(err);
            });
            return this.mapListService.updateWAMFileInCache(domain, filePath, wam);
        };
        const update = () =>
            notify().catch((err) => {
                console.error("Failed to update the map list after PATCH", err);
                Sentry.captureException(err);
                // The service retries. Shutdown notes it too, if this cannot be written now.
                return this.mapListService.noteUnrepaired(domain, filePath).catch(() => undefined);
            });
        const notifyLater = () => {
            void update();
        };
        // The answer waits for the list, as long as that is quick: a process stopped after it would leave it behind.
        const briefly = async (work: Promise<unknown>) => {
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([
                work,
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, UploadController.listWaitMs);
                }),
            ]);
            clearTimeout(timer);
        };
        const mark = () =>
            this.mapListService
                .noteUnrepaired(domain, filePath)
                .catch((error: unknown) => console.warn("Could not mark the map list around a PATCH", error));
        // Marked again once the file holds the change: a reader of the list can have cleared the first mark after
        // reading the room as it was.
        const updateBriefly = () => briefly(Promise.all([mark(), update()]));
        // Before the write: a process killed before the list has the change leaves the entry marked for the next one
        // to repair.
        const noteBriefly = () => briefly(mark());
        return { update, notifyLater, updateBriefly, noteBriefly };
    }

    private patch() {
        /**
         * This endpoint is used to patch aany WAM file using the JSON Patch notation.
         */
        this.app.patch(/.*\.wam$/, passportAuthenticator, (req, res, next) => {
            (async () => {
                const filePath = req.path;

                if (filePath.includes("..")) {
                    // Attempt to override filesystem. That' a hack!
                    res.status(400).send("Invalid path");
                    return;
                }

                const virtualPath = mapPath(filePath, req);
                const write = () =>
                    editionLocks.waitForLock(virtualPath, async () => {
                        const mapValidator = new MapValidator("error", new HttpFileFetcher(req.url));

                        let errors: Partial<OrganizedErrors> = {};

                        // A map switch can land between an editor command and its next autosave.
                        // Use the live copy under the edit lock. Never mutate it before the write succeeds.
                        // A PATCH is never a create, even if a cached copy outlived the file.
                        const version = {};
                        const stored = await this.fileSystem.readFileAsString(virtualPath, version);
                        mapsManager.reconcilePendingPatch(virtualPath, stored);
                        const operations = req.body as Operation[];
                        const linkOnly =
                            operations.length === 1 &&
                            operations[0]?.op === "replace" &&
                            operations[0].path === "/mapUrl";
                        const dirty = mapsManager.getUnsavedWam(virtualPath, stored);
                        const source =
                            linkOnly && dirty
                                ? applyDirtyWamToStored(stored, dirty)
                                : dirty ?? (JSON.parse(stored) as WAMFileFormat);
                        // A URL-only patch must preserve even fields unknown to this build. The validator below
                        // checks the result without re-serializing the migrated version over the original.
                        const content = linkOnly ? source : wamFileMigration.migrate(source);
                        if (!linkOnly) {
                            content.vendor ??= {};
                            content.metadata ??= {};
                        }
                        const patchedContent = jsonpatch.applyPatch(content, operations, true, false).newDocument;

                        const patchedContentString = JSON.stringify(patchedContent);
                        const result = mapValidator.validateWAMFile(patchedContentString);
                        if (!result.ok) {
                            errors = {
                                map: [
                                    {
                                        type: "error",
                                        message: "Invalid WAM file format.",
                                        details: generateErrorMessage(result.error.issues ?? []),
                                    },
                                ],
                            };
                            res.status(400).json(errors);
                            return;
                        }

                        const { update, notifyLater, updateBriefly, noteBriefly } = this.patchNotifications(
                            this.getFullUrlFromRequest(req),
                            storageDomain(req),
                            filePath,
                            result.value
                        );

                        await noteBriefly();
                        try {
                            await this.fileSystem.writeStringAsFile(virtualPath, patchedContentString, version);
                        } catch (error) {
                            // The store may have committed the write before the connection failed, with or without an
                            // ETag. Confirm the exact bytes under the edit lock, or the copy in memory would write the
                            // old ones back. Never repeat the write here.
                            let current: string;
                            try {
                                current = await this.fileSystem.readFileAsString(virtualPath);
                            } catch (readError) {
                                if (isRefusedOutright(error) && readError instanceof FileNotFoundError) {
                                    // Another map-storage removed the room, and nothing of ours can land there now:
                                    // what was not saved is kept beside it, and the copy in memory goes.
                                    await mapsManager.keepUnsaved(virtualPath);
                                    mapsManager.clearAfterUpload(virtualPath);
                                    this.announceReplacement(
                                        this.getFullUrlFromRequest(req),
                                        storageDomain(req),
                                        virtualPath
                                    );
                                    throw error;
                                }
                                const resident = mapsManager.getGameMap(virtualPath) !== undefined;
                                const wamUrl = this.getFullUrlFromRequest(req);
                                const domain = storageDomain(req);
                                const announce = () => this.announceReplacement(wamUrl, domain, virtualPath);
                                if (resident)
                                    mapsManager.markPendingPatch(virtualPath, patchedContentString, notifyLater);
                                else announce();
                                // The write can land after that, and an open room nobody edits stops being looked at.
                                this.announceIfItLands(virtualPath, patchedContentString, stored, announce, resident);
                                mapsManager.distrustFile(virtualPath);
                                Sentry.captureException(readError);
                                throw error;
                            }
                            if (current !== patchedContentString) {
                                // The next save reads the file first. It writes an open map over a partly written
                                // file, and merges with a write that lands after all.
                                mapsManager.distrustFile(virtualPath);
                                // Still the old bytes, but the request can land later.
                                if (current === stored) {
                                    this.queueMapListCheck(storageDomain(req), virtualPath);
                                    const wamUrl = this.getFullUrlFromRequest(req);
                                    const domain = storageDomain(req);
                                    this.announceIfItLands(
                                        virtualPath,
                                        patchedContentString,
                                        stored,
                                        () => this.announceReplacement(wamUrl, domain, virtualPath),
                                        mapsManager.getGameMap(virtualPath) !== undefined
                                    );
                                }
                                throw error;
                            }
                        }
                        this.lateWrites.delete(virtualPath);
                        mapsManager.clearAfterUpload(virtualPath);

                        // A cache rebuild can outlast Orbit's timeout, and a failed one is repaired later: neither
                        // makes a durable change an error.
                        if (linkOnly) await updateBriefly();
                        else await update();
                        res.json({ success: true });
                    });
                await this.mapListService.whileWriting(storageDomain(req), filePath, write);
            })().catch((e) => {
                console.error(`[${new Date().toISOString()}]`, e);
                Sentry.captureException(e);
                next(e);
            });
        });
    }

    private async createWAMFileIfMissing(
        tmjKey: string,
        zipEntry: unzipper.File,
        zip: unzipper.CentralDirectory,
        announce: () => void
    ): Promise<boolean> {
        const wamPath = tmjKey.slice().replace(".tmj", ".wam");
        let made = false;
        if (!(await this.fileSystem.isFile(wamPath))) {
            // Get the content of the file as a string
            const buffer = await zipEntry.buffer();
            const tmjString = buffer.toString("utf-8");

            // Using "as" instead of Zod because the Zod check was already performed before.
            const tmjContent = JSON.parse(tmjString) as ITiledMap;
            const content = await this.getFreshWAMFileContent(`./${path.basename(tmjKey)}`, tmjContent);
            await lockInFolderChange(wamPath, async () => {
                const resident = mapsManager.getGameMap(wamPath) !== undefined;
                if (resident) {
                    if (await this.fileSystem.isFile(wamPath)) return;
                    // Another map-storage removed the room this copy is of: what was not saved is kept beside it.
                    await mapsManager.keepUnsaved(wamPath);
                    mapsManager.clearAfterUpload(wamPath);
                }
                // Another writer's file is as good: this only fills a gap.
                made = await this.createWam(wamPath, JSON.stringify(content, null, 4), announce);
                // Whoever is in the room still has the removed one.
                if (resident) announce();
            });
        }
        return made;
    }

    private async getFreshWAMFileContent(tmjFilePath: string, tmjContent: ITiledMap): Promise<WAMFileFormat> {
        const nameProperty = tmjContent.properties?.find((property) => property.name === "mapName");
        let name: string | undefined;
        if (nameProperty?.type === "string") {
            name = nameProperty.value;
        }

        const descriptionProperty = tmjContent.properties?.find((property) => property.name === "mapDescription");
        let description: string | undefined;
        if (descriptionProperty?.type === "string") {
            description = descriptionProperty.value;
        }

        const thumbnailProperty = tmjContent.properties?.find((property) => property.name === "mapImage");
        let thumbnail: string | undefined;
        if (thumbnailProperty?.type === "string") {
            thumbnail = thumbnailProperty.value;
        }

        const copyrightProperty = tmjContent.properties?.find((property) => property.name === "mapCopyright");
        let copyright: string | undefined;
        if (copyrightProperty?.type === "string") {
            copyright = copyrightProperty.value;
        }

        let wamFile: WAMFileFormat | undefined;

        if (WAM_TEMPLATE_URL) {
            const response = await axios.get(WAM_TEMPLATE_URL);
            wamFile = WAMFileFormat.parse(wamFileMigration.migrate(response.data));
            wamFile.mapUrl = tmjFilePath;
            wamFile.metadata = {
                ...wamFile.metadata,
                name,
                description,
                thumbnail,
                copyright,
            };
        } else {
            const urls = ENTITY_COLLECTION_URLS?.split(",").filter((url) => url != "") ?? [];
            wamFile = {
                version: wamFileMigration.getLatestVersion(),
                mapUrl: tmjFilePath,
                areas: [],
                entities: {},
                entityCollections: urls.map((url) => ({
                    url,
                    type: "file",
                })),
                settings: undefined,
                metadata: {
                    name,
                    description,
                    thumbnail,
                    copyright,
                },
            };
        }
        return wamFile;
    }
    /**
     * Let's filter out any file starting with "."
     */
    private filterFile(path: string): boolean {
        const paths = path.split(/[/\\]/);
        for (const subPath of paths) {
            if (subPath.startsWith(".")) {
                return false;
            }
        }
        return true;
    }

    private getDownload() {
        this.app.get("/download", passportAuthenticator, (req, res, next) => {
            (async () => {
                const directoryRaw = req.query.directory;
                const directory = z.string().optional().parse(directoryRaw) || "./";

                if (directory.includes("..")) {
                    // Attempt to override filesystem. That' a hack!
                    res.status(400).send("Invalid directory");
                    return;
                }

                // Let's explicitly forbid 2 uploads from running at the same time using a p-limit of 1.
                // Uploads will be serialized.
                const virtualDirectory = mapPath(directory, req);

                let archiveName: string | undefined;
                if (directory) {
                    const baseName = path.basename(directory);
                    if (baseName !== "." && baseName !== "") {
                        archiveName = baseName + ".zip";
                    }
                }
                if (archiveName === undefined) {
                    archiveName = "map.zip";
                }

                res.attachment(archiveName);

                const archive = archiver("zip", {
                    zlib: { level: 9 }, // Sets the compression level.
                });

                // good practice to catch warnings (ie stat failures and other non-blocking errors)
                archive.on("warning", function (err) {
                    if (err.code === "ENOENT") {
                        // log warning
                        console.warn(`[${new Date().toISOString()}] File not found: `, err);
                    } else {
                        console.error(`[${new Date().toISOString()}] A warning occurred while Zipping file: `, err);
                        Sentry.captureException(`A warning occurred while Zipping file: ${JSON.stringify(err)}`);
                    }
                });

                // good practice to catch this error explicitly
                archive.on("error", function (err) {
                    console.error(`[${new Date().toISOString()}] An error occurred while Zipping file: `, err);
                    Sentry.captureException(`An error occurred while Zipping file: ${JSON.stringify(err)}`);
                    res.status(500).send("An error occurred");
                });

                // pipe archive data to the file
                archive.pipe(res);

                await this.fileSystem.archiveDirectory(archive, virtualDirectory);

                await archive.finalize();
            })().catch((e) => {
                console.error(`[${new Date().toISOString()}]`, e);
                Sentry.captureException(e);
                next(e);
            });
        });
    }

    private async removeDirectory(
        directory: string,
        domain: string,
        keep?: string[],
        first?: () => Promise<void>,
        last?: () => Promise<void>,
        onRemoved?: (key: string) => void
    ): Promise<void> {
        const root = directoryRoot(directory);
        const matches = (key: string) => atOrBelow(root, key);
        await withDirectoryChange([root], async () => {
            await first?.();
            // Retire confirmed removals only. ZIP uploads can preserve an edited WAM paired with a TMJ.
            const removedWams: string[] = [];
            const removed = (key?: string) => {
                if (key === undefined) {
                    for (const loaded of mapsManager.getLoadedMaps().filter(matches))
                        mapsManager.clearAfterUpload(loaded);
                } else {
                    onRemoved?.(key);
                    if (key.endsWith(".wam")) {
                        removedWams.push(key);
                        mapsManager.clearAfterUpload(key);
                    }
                }
            };
            // Listed first: a lost reply can remove a room's file without ever reporting it. A listing that fails must
            // not stop the deletion.
            const folder = root && !root.endsWith("/") ? root + "/" : root;
            const listed = await this.fileSystem.listFiles(folder, ".wam").then(
                (files) => files.map((file) => folder + file),
                (error: unknown) => {
                    console.warn(`[${new Date().toISOString()}] Could not list ${folder} before deleting it`, error);
                    // The map list names the rooms it knows of: those are the entries that could go out of date.
                    return this.mapListService.readCacheFile(domain).then(
                        (cache) =>
                            Object.keys(cache.maps)
                                .map((path) => mapPathUsingDomain(path, domain))
                                .filter(matches),
                        () => []
                    );
                }
            );
            const check = pLimit(10);
            try {
                if (keep) await this.fileSystem.deleteFilesExceptWAM(directory, keep, removed);
                else await this.fileSystem.deleteFiles(directory, removed);
            } catch (error) {
                const reported = new Set(removedWams);
                const unreported = await Promise.all(
                    listed
                        .filter((file) => !reported.has(file))
                        .map((file) =>
                            check(async () =>
                                (await this.fileSystem.isFile(file).catch(() => false)) ? undefined : file
                            )
                        )
                );
                const unsure = [...removedWams, ...unreported.filter((file) => file !== undefined)];
                if (unsure.length) await this.mapListService.queueRemovalRepairs(domain, unsure);
                throw error;
            } finally {
                // A lost reply or an empty retry can leave a loaded map without a removal callback.
                // Only recheck affected keys still in memory, excluding WAMs preserved by the ZIP.
                const retained = new Set(keep?.map((file) => folder + file.replace(/\.tmj$/, ".wam")));
                const pending = mapsManager.getLoadedMaps().filter((key) => matches(key) && !retained.has(key));
                await Promise.all(
                    pending.map((key) =>
                        check(() => mapsManager.recheckRemoval(key).catch((error) => Sentry.captureException(error)))
                    )
                );
            }
            await last?.();
        });
    }

    private deleteFile() {
        this.app.delete("/{*splat}", passportAuthenticator, (req, res, next) => {
            (async () => {
                const filePath = req.path;

                if (filePath.includes("..")) {
                    // Attempt to override filesystem. That' a hack!
                    res.status(400).send("Invalid path");
                    return;
                }

                const virtualPath = mapPath(filePath, req);
                if (isRecoveryCopy(virtualPath)) {
                    res.status(403).send(RECOVERY_COPY_REFUSAL);
                    return;
                }

                const isWamFile = filePath.endsWith(".wam");

                if (isWamFile) {
                    const remove = () =>
                        editionLocks.waitForLock(virtualPath, async () => {
                            const gameMap = await mapsManager.getOrLoadGameMap(virtualPath);
                            const areas = gameMap.getGameMapAreas()?.getAreas().values();

                            if (areas) {
                                const promises = Array.from(areas).reduce((acc, currArea) => {
                                    currArea.properties.forEach((property) => {
                                        const resourceUrl = property.resourceUrl;
                                        if (resourceUrl) {
                                            acc.push(
                                                limit(() =>
                                                    _axios.delete(resourceUrl, { data: property, timeout: 5000 })
                                                )
                                            );
                                        }
                                    });
                                    return acc;
                                }, [] as Promise<unknown>[]);

                                try {
                                    await Promise.all(promises);
                                } catch (error) {
                                    console.error(
                                        `[${new Date().toISOString()}] Failed to execute all request on resourceUrl`,
                                        error
                                    );
                                }
                            }
                            try {
                                await this.fileSystem.deleteFiles(virtualPath);
                            } catch (error) {
                                // The store may have removed this WAM before its response was lost.
                                // An inconclusive check keeps the edit pending verification before the next save.
                                await mapsManager
                                    .recheckRemoval(virtualPath)
                                    .catch((err) => Sentry.captureException(err));
                                await this.mapListService.queueRemovalRepairs(storageDomain(req), [virtualPath]);
                                throw error;
                            }
                            mapsManager.clearAfterUpload(virtualPath);
                        });
                    await this.mapListService.whileWriting(storageDomain(req), filePath, remove);

                    // FIXME: We should call the refresh for all WAM files deleted (in subdirectories too)
                    uploadDetector.refresh(this.getFullUrlFromRequest(req)).catch((err) => {
                        console.error(`[${new Date().toISOString()}]`, err);
                        Sentry.captureException(err);
                    });
                } else {
                    await this.removeDirectory(virtualPath, storageDomain(req));
                }

                await this.mapListService.generateCacheFile(storageDomain(req));

                res.sendStatus(204);
            })().catch((e) => {
                console.error(`[${new Date().toISOString()}]`, e);
                Sentry.captureException(e);
                next(e);
            });
        });
    }

    private getFullUrlFromRequest(req: Request): string {
        return `${req.protocol}://${req.hostname}${req.header("x-forwarded-prefix") || ""}${req.originalUrl}`;
    }

    private move() {
        this.app.post("/move", passportAuthenticator, (req, res, next) => {
            (async () => {
                const verifiedBody = z
                    .object({
                        source: z.string(),
                        destination: z.string(),
                        // Moves a folder into one that may already hold some of its files.
                        merge: z.boolean().optional(),
                    })
                    .safeParse(req.body);

                if (!verifiedBody.success) {
                    res.status(400).send("Invalid request :" + verifiedBody.error.message);
                    return;
                }

                const { source, destination, merge } = verifiedBody.data;

                if (source.includes("..") || destination.includes("..")) {
                    // Attempt to override filesystem. That' a hack!
                    res.status(400).send("Invalid directory");
                    return;
                }

                const virtualPath = mapPath(source, req);
                const newVirtualPath = mapPath(destination, req);

                // Moving a copy away is as much a change as writing over it.
                if (isRecoveryCopy(virtualPath) || isRecoveryCopy(newVirtualPath)) {
                    res.status(403).send(RECOVERY_COPY_REFUSAL);
                    return;
                }

                const from = directoryRoot(virtualPath);
                const to = directoryRoot(newVirtualPath);
                await withDirectoryChange([from, to], async () => {
                    // Moving nothing must not read as success. A file, or everything below a folder.
                    const folder = virtualPath === "" || virtualPath.endsWith("/") ? virtualPath : virtualPath + "/";
                    if (!(await this.fileSystem.exist(folder)) && !(await this.fileSystem.isFile(virtualPath))) {
                        res.status(404).send("Source does not exist!");
                        return;
                    }

                    // A single file is never merged: it either has the place to itself or does not move.
                    const merging = merge === true && !(await this.fileSystem.isFile(virtualPath));
                    if (merging && (!from || !to || atOrBelow(from, to) || atOrBelow(to, from))) {
                        res.status(400).send("Invalid directory");
                        return;
                    }

                    const loaded = mapsManager.getLoadedMaps();
                    const taken = merging
                        ? await this.fileSystem.isFile(newVirtualPath)
                        : await this.isTaken(newVirtualPath);
                    if (loaded.some((key) => atOrBelow(to, key)) || taken) {
                        res.status(409).send("Destination already exist!");
                        return;
                    }

                    // Save pending edits at the source so they travel with the move. Retire those copies
                    // before moving, even if an S3 copy/delete later succeeds for only some of the keys.
                    for (const key of loaded.filter((key) => atOrBelow(from, key))) {
                        // eslint-disable-next-line no-await-in-loop
                        await mapsManager.saveMapNow(key, true);
                        mapsManager.clearAfterUpload(key);
                    }
                    if (!merging) {
                        await this.fileSystem.move(virtualPath, newVirtualPath);
                    } else if (!(await this.mergeFolder(folder, newVirtualPath.replace(/\/*$/, "/")))) {
                        res.status(409).send("Destination already exist!");
                    }
                });
                if (res.headersSent) return;
                await this.mapListService.generateCacheFile(storageDomain(req));
                res.sendStatus(200);
            })().catch((e) => {
                console.error(`[${new Date().toISOString()}]`, e);
                Sentry.captureException(e);
                next(e);
            });
        });
    }

    // A file or a folder of exactly this name. On S3 a longer name is not one: a room's recovery copy starts with
    // the room's own name.
    private async isTaken(key: string): Promise<boolean> {
        const folder = key === "" || key.endsWith("/") ? key : key + "/";
        if (await this.fileSystem.exist(folder)) return true;
        return key !== folder && (await this.fileSystem.isFile(key));
    }

    /**
     * Moves a folder's files one by one into a folder that may already hold some of them, which is what a move that
     * was cut off leaves behind. Nothing moves, and it answers false, when a file would land on a different one.
     */
    private async mergeFolder(from: string, to: string): Promise<boolean> {
        const files = await this.fileSystem.listFiles(from);
        const there = new Set((await this.fileSystem.exist(to)) ? await this.fileSystem.listFiles(to) : []);
        for (const file of files.filter((file) => there.has(file))) {
            // eslint-disable-next-line no-await-in-loop
            if (!(await this.fileSystem.sameContent(from + file, to + file))) return false;
        }
        const results = await Promise.allSettled(
            files.map((file) =>
                limit(() =>
                    there.has(file)
                        ? this.fileSystem.deleteFiles(from + file)
                        : this.fileSystem.move(from + file, to + file)
                )
            )
        );
        // Every move has ended before the folders are unlocked, so the caller can safely move them back.
        for (const result of results) if (result.status === "rejected") throw result.reason;
        if (!(await this.fileSystem.listFiles(from)).length) await this.fileSystem.deleteFiles(from);
        return true;
    }

    private copy() {
        this.app.post("/copy", passportAuthenticator, (req, res, next) => {
            (async () => {
                const verifiedBody = z
                    .object({
                        source: z.string(),
                        destination: z.string(),
                    })
                    .safeParse(req.body);

                if (!verifiedBody.success) {
                    res.status(400).send("Invalid request :" + verifiedBody.error.message);
                    return;
                }

                const { source, destination } = verifiedBody.data;

                if (source.includes("..") || destination.includes("..")) {
                    // Attempt to override filesystem. That' a hack!
                    res.status(400).send("Invalid directory");
                    return;
                }

                const virtualPath = mapPath(source, req);
                const newVirtualPath = mapPath(destination, req);

                // Copying from a copy stays allowed: that is how its edits are recovered.
                if (isRecoveryCopy(newVirtualPath)) {
                    res.status(403).send(RECOVERY_COPY_REFUSAL);
                    return;
                }

                if (await this.isTaken(newVirtualPath)) {
                    res.status(409).send("Destination already exist!");
                    return;
                }

                await this.fileSystem.copy(virtualPath, newVirtualPath);
                await this.mapListService.generateCacheFile(storageDomain(req));
                res.sendStatus(201);
            })().catch((e) => {
                console.error(`[${new Date().toISOString()}]`, e);
                Sentry.captureException(e);
                next(e);
            });
        });
    }

    private getMaps() {
        /**
         * @openapi
         * /maps:
         *   get:
         *     description: Returns the list of maps
         *     produces:
         *      - "application/json"
         *     responses:
         *      200:
         *         description: The details of the logged user
         *         content:
         *           application/json:
         *             schema:
         *               type: object
         *               properties:
         *                 version:
         *                   type: string
         *                 maps:
         *                   type: object
         *                   properties:
         *                     mapUrl: string
         *                     metadata:
         *                       type: object
         *                       properties:
         *                         name: string
         *                         description: string
         *                         copyright: string
         *                         thumbnail: string
         *                     vendor:
         *                       type: object
         */
        this.app.get("/maps", (req, res, next) => {
            (async () => {
                try {
                    const parsedCacheFile = await this.mapListService.readCacheFile(storageDomain(req));
                    res.json(parsedCacheFile);
                    return;
                } catch (e) {
                    if (e instanceof FileNotFoundError || e instanceof ZodError) {
                        // No cache file or invalid cache file? What the hell? Let's try to regenerate the cache file
                        await this.mapListService.generateCacheFile(storageDomain(req));
                        // Now that the cache file is generated, let's retry serving the file.
                        const parsedCacheFile = await this.mapListService.readCacheFile(storageDomain(req));
                        res.json(parsedCacheFile);
                        return;
                    }
                    throw e;
                }
            })().catch((e) => {
                console.error(`[${new Date().toISOString()}]`, e);
                Sentry.captureException(e);
                next(e);
            });
        });
    }
}
