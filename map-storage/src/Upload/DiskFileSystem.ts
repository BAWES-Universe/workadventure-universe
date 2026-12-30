import path from "path";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { Archiver } from "archiver";
import type { NextFunction, Response } from "express";
import * as fs from "fs-extra";
import type * as unzipper from "unzipper";
import { MapListService } from "../Services/MapListService";
import { FileNotFoundError } from "./FileNotFoundError";
import type { FileSystemInterface, FileVersion } from "./FileSystemInterface";
import { NodeError } from "./NodeError";
import { isHistoryCopy, RECOVERY_COPY } from "./RecoveryCopy";
import { HISTORY_FOLDER, isInHistory, keepRoomHistory } from "./RoomHistory";

const TEMPORARY_NAME = /^\.wam-create-[0-9a-f-]{36}\.tmp$/;

// What link() answers on a disk that has no hard links.
const NO_HARD_LINKS = ["EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"];

export class DiskFileSystem implements FileSystemInterface {
    public constructor(private baseDirectory: string) {}

    async deleteFiles(path: string, removed?: (key?: string) => void): Promise<void> {
        const fullPath = this.getFullPath(path);
        if (isInHistory(path)) {
            // Only a single copy is ever removed, never a folder of them.
            if (RECOVERY_COPY.test(path)) await fs.rm(fullPath, { force: true });
            return;
        }
        if (await fs.pathExists(fullPath)) {
            if ((await fs.stat(fullPath)).isFile()) {
                await keepRoomHistory(this, path);
                await fs.rm(fullPath, { force: true });
            } else if (resolve(fullPath) === resolve(this.baseDirectory)) {
                // Special case: if root dir, empty the directory but don't try to remove it (we might not have the right to do so)
                await this.keepRoomsWithin(path, await this.getAllFilesWithin(fullPath, fullPath));
                const history = HISTORY_FOLDER.replace("/", "");
                for (const entry of await fs.promises.readdir(fullPath)) {
                    // eslint-disable-next-line no-await-in-loop
                    if (entry !== history) await fs.rm(`${fullPath}/${entry}`, { recursive: true, force: true });
                }
            } else {
                await this.keepRoomsWithin(path, await this.getAllFilesWithin(fullPath, fullPath));
                await fs.rm(fullPath, { recursive: true, force: true });
            }
            removed?.();
        }
    }

    /** Copies every room about to be removed, before any of them is: one failure leaves them all in place. */
    private async keepRoomsWithin(directory: string, files: string[]): Promise<void> {
        for (const file of files) {
            const key = path.posix.join(directory, file).replace(/^\/+/, "");
            // eslint-disable-next-line no-await-in-loop
            if (!isInHistory(key)) await keepRoomHistory(this, key);
        }
    }

    async deleteFilesExceptWAM(
        directory: string,
        filesFromZip: string[],
        removed?: (key: string) => void
    ): Promise<void> {
        const fullPath = this.getFullPath(directory);
        if (await fs.pathExists(fullPath)) {
            const files = await this.getAllFilesWithin(fullPath, fullPath);
            const brought = new Set(filesFromZip);
            const doomed: string[] = [];
            for (const file of files) {
                // What the ZIP brings under the same name is written over, never removed first.
                if (RECOVERY_COPY.test(file) || brought.has(file)) continue;
                if (file.includes(".wam")) {
                    const tmjKey = file.slice().replace(".wam", ".tmj");
                    // Keep the old WAM until its replacement is published under the edit lock.
                    if (filesFromZip.includes(tmjKey) || filesFromZip.includes(file)) {
                        continue;
                    }
                }
                doomed.push(file);
            }
            await this.keepRoomsWithin(directory, doomed);
            const promises = doomed.map((file) =>
                fs.promises.unlink(path.resolve(fullPath, file)).then(
                    () => {
                        removed?.(path.posix.join(directory, file).replace(/^\/+/, ""));
                    },
                    (error: NodeJS.ErrnoException) => {
                        // Gone already is what was wanted.
                        if (error.code !== "ENOENT") throw error;
                    }
                )
            );
            // Keep the directory lock until every unlink has finished, even on a partial failure.
            const results = await Promise.allSettled(promises);
            for (const result of results) if (result.status === "rejected") throw result.reason;
        }
    }

    async exist(virtualPath: string): Promise<boolean> {
        const fullPath = this.getFullPath(virtualPath);
        return await fs.pathExists(fullPath);
    }

    // A missing file is certain on a disk, so nothing is ever only inferred here.
    async isFile(virtualPath: string, _inferred?: () => void): Promise<boolean> {
        try {
            return (await fs.promises.stat(this.getFullPath(virtualPath))).isFile();
        } catch (error) {
            // ENOTDIR: a file stands where a folder of the path would be, so nothing is at it.
            if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
            throw error;
        }
    }

    async move(virtualPath: string, newVirtualPath: string): Promise<void> {
        const fullPath = this.getFullPath(virtualPath);
        const newFullPath = this.getFullPath(newVirtualPath);

        await fs.move(fullPath, newFullPath);
    }

    async copy(virtualPath: string, newVirtualPath: string): Promise<void> {
        const fullPath = this.getFullPath(virtualPath);
        const newFullPath = this.getFullPath(newVirtualPath);

        await fs.copy(fullPath, newFullPath, {
            recursive: true,
            errorOnExist: true,
            // A file being written right now can be renamed away before it is copied.
            filter: (source) => !TEMPORARY_NAME.test(path.basename(source)),
        });
    }

    async writeFile(zipEntry: unzipper.File, targetFilePath: string): Promise<void> {
        return this.replaceFile(this.getFullPath(targetFilePath), (file, flag, mode) =>
            pipeline(zipEntry.stream(), fs.createWriteStream(file, { flags: flag, mode }))
        );
    }

    private isLink(fullPath: string): Promise<boolean> {
        return fs.promises.lstat(fullPath).then(
            (stat) => stat.isSymbolicLink(),
            () => false
        );
    }

    private isReadable(fullPath: string): Promise<boolean> {
        return fs.promises.access(fullPath, fs.constants.R_OK).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
                if (error.code !== "EACCES") throw error;
                return false;
            }
        );
    }

    /** A name no listing shows (see getAllFilesWithin). */
    private temporaryPath(directory: string): string {
        return path.join(directory, `.wam-create-${randomUUID()}.tmp`);
    }

    /** Node cannot read access lists: GNU cp copies them with the mode, and leaves the content as it is. */
    private async copyAccess(from: string, to: string, mode: number): Promise<void> {
        try {
            await promisify(execFile)("cp", ["--attributes-only", "--preserve=mode", "--", from, to]);
        } catch (error) {
            // Without GNU cp (a Mac, BusyBox) only the mode can be given. Any other failure stops the write.
            const { code, stderr } = error as { code?: unknown; stderr?: string };
            if (code !== "ENOENT" && !/(illegal|unrecognized) option/.test(stderr ?? "")) throw error;
            await fs.promises.chmod(to, mode);
        }
    }

    /**
     * Replaces a file in one step: a write that stops partway (a full disk) leaves the earlier file as it was. Where
     * the folder takes no new file, or the file is mounted on its own, it is written in place, as before.
     */
    private async replaceFile(
        fullPath: string,
        write: (path: string, flag: "w" | "wx", mode?: number) => Promise<void>
    ): Promise<void> {
        await fs.mkdirp(path.dirname(fullPath));
        // As a plain write would: through a link to its target, and keeping who may read the file.
        const target = await fs.promises.realpath(fullPath).catch(() => fullPath);
        const found = await fs.promises.stat(target).then(
            (stat) => (stat.isFile() ? stat : undefined),
            () => undefined
        );
        // A link whose target is missing: a plain write creates the target and keeps the link.
        if (!found && (await this.isLink(fullPath))) return write(fullPath, "w");
        // The access list is read from the file itself: one that may only be written is written in place.
        if (found && !(await this.isReadable(target))) return write(target, "w");
        const temporary = this.temporaryPath(path.dirname(target));
        try {
            // Nobody else reads it while it is written: the file it replaces may be private.
            await write(temporary, "wx", found ? 0o600 : undefined);
            if (found) {
                // Its owner and group say who may read it too. Where they cannot be given, it is written in place.
                const made = await fs.promises.stat(temporary);
                if (made.uid !== found.uid || made.gid !== found.gid)
                    await fs.promises.chown(temporary, found.uid, found.gid);
                // Takes the mode and the access list of the file it replaces. A plain chmod would drop the list and
                // give the group what the list's mask allows.
                await this.copyAccess(target, temporary, found.mode);
            }
            await fs.promises.rename(temporary, target);
        } catch (error) {
            await fs.promises
                .rm(temporary, { force: true })
                .catch((cleanupError) => console.error("Failed to clean up", temporary, cleanupError));
            const code = (error as NodeJS.ErrnoException).code;
            // A full disk met while writing the temporary file is thrown, never written in place.
            if (!found || !["EACCES", "EPERM", "EBUSY", "EROFS"].includes(code ?? "")) throw error;
            await write(target, "w");
        }
    }

    async listFiles(virtualDirectory: string, extension?: string): Promise<string[]> {
        const pathToDir = path.resolve(this.baseDirectory, virtualDirectory);
        const list = await this.getAllFilesWithin(pathToDir, pathToDir);
        if (!extension) {
            return list;
        }
        return list.filter((file) => path.extname(file) === extension);
    }

    private getFullPath(filePath: string) {
        if (filePath.includes("..")) {
            throw new Error("Invalid path.");
        }
        return path.resolve(path.join(this.baseDirectory, filePath));
    }

    serveStaticFile(virtualPath: string, res: Response, next: NextFunction): void {
        (async () => {
            const fullPath = this.getFullPath(virtualPath);
            // A disk that cannot be read is not a missing file: the game server opens a room's areas for a missing one.
            const found = await fs.promises.stat(fullPath).catch((error: NodeJS.ErrnoException) => {
                if (["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes(error.code ?? "")) return undefined;
                throw error;
            });
            if (found) {
                res.sendFile(fullPath, (err) => {
                    if (err) {
                        next(err);
                    }
                });
            } else {
                next();
            }
        })().catch((e) => {
            next(e);
        });
    }

    async readFileAsString(virtualPath: string, _version?: FileVersion, _readOnly?: boolean): Promise<string> {
        const fullPath = this.getFullPath(virtualPath);
        try {
            return await fs.readFile(fullPath, {
                encoding: "utf-8",
            });
        } catch (e) {
            const nodeError = NodeError.safeParse(e);
            if (e instanceof Error && nodeError.success && nodeError.data.code === "ENOENT") {
                throw new FileNotFoundError(e.message, {
                    cause: e,
                });
            }
            throw e;
        }
    }

    async writeStringAsFile(virtualPath: string, content: string, _version?: FileVersion): Promise<void> {
        await keepRoomHistory(this, virtualPath, content);
        return this.replaceFile(this.getFullPath(virtualPath), (file, flag, mode) =>
            fs.promises.writeFile(file, content, { encoding: "utf-8", flag, mode })
        );
    }

    /** A disk has one writer to a file at a time: there is no stale write for it to refuse. */
    assertCanUpdate(): Promise<void> {
        return Promise.resolve();
    }

    /** Nothing to find out first: a disk can always create a file without replacing one. */
    assertCanCreate(): Promise<void> {
        return Promise.resolve();
    }

    /** Where a new file for this path goes, or undefined if there is one. A link that points nowhere is none. */
    private async pathToCreate(fullPath: string, followed = 0): Promise<string | undefined> {
        try {
            const found = await fs.promises.lstat(fullPath);
            if (!found.isSymbolicLink() || (await fs.pathExists(fullPath))) return undefined;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return fullPath;
            throw error;
        }
        // As many as the system itself follows: past that nothing is there to be taken for an existing file.
        if (followed >= 40) throw new Error(`Too many links to follow: ${fullPath}`);
        // Create its target, and keep the link. A relative target is read from the folder the link really is in.
        const directory = await fs.promises.realpath(path.dirname(fullPath));
        return this.pathToCreate(path.resolve(directory, await fs.promises.readlink(fullPath)), followed + 1);
    }

    /** Never over a file, but others can see this one while it is written. */
    private async writeNewFile(fullPath: string, content: string, mode?: number): Promise<boolean> {
        const handle = await fs.promises.open(fullPath, "wx", mode).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "EEXIST") return undefined;
            throw error;
        });
        if (!handle) return false;
        try {
            try {
                await handle.writeFile(content);
            } finally {
                await handle.close();
            }
        } catch (error) {
            await fs.promises
                .rm(fullPath, { force: true })
                .catch((cleanupError) => console.error("Failed to clean up", fullPath, cleanupError));
            throw error;
        }
        return true;
    }

    async writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean> {
        // Refuse an existing file even when the disk is full or read-only.
        const fullPath = await this.pathToCreate(this.getFullPath(virtualPath));
        if (fullPath === undefined) return false;
        const dir = path.dirname(fullPath);
        await fs.mkdirp(dir);
        // Publish a complete file in one step. Unlike rename, link cannot replace the winner of a race.
        const temporary = this.temporaryPath(dir);
        // A room's history can hold what its file no longer shows, and the file may be private.
        const mode = isHistoryCopy(virtualPath) ? 0o600 : undefined;
        const handle = await fs.promises.open(temporary, "wx", mode);
        try {
            try {
                await handle.writeFile(content);
            } finally {
                await handle.close();
            }
            try {
                await fs.promises.link(temporary, fullPath);
                return true;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code ?? "";
                if (code === "EEXIST") return false;
                if (!NO_HARD_LINKS.includes(code)) throw error;
                return await this.writeNewFile(fullPath, content, mode);
            }
        } finally {
            await fs.promises.unlink(temporary).catch((error) => console.error("Failed to clean up", temporary, error));
        }
    }

    async writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void> {
        return this.replaceFile(this.getFullPath(virtualPath), (file, flag, mode) =>
            fs.promises.writeFile(file, content, { flag, mode })
        );
    }

    archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void> {
        const fullPath = this.getFullPath(virtualPath);
        archiver.glob("**/*", { cwd: fullPath, ignore: [MapListService.CACHE_NAME, "**/*.wam.history-*.bak"] });
        return Promise.resolve();
    }

    async getAllFilesWithin(dir: string, startingDir: string): Promise<string[]> {
        try {
            let results: string[] = [];
            const list = await fs.promises.readdir(dir);
            for (let file of list) {
                // A concurrent create may unlink its temporary file before stat, invalidating this whole listing.
                if (TEMPORARY_NAME.test(file)) continue;
                file = path.resolve(dir, file);
                // TODO: Optimize this by using a Promise.all
                // eslint-disable-next-line no-await-in-loop
                const stat = await fs.promises.stat(file);
                if (stat && stat.isDirectory()) {
                    /* Recurse into a subdirectory */
                    // TODO: Optimize this by using a Promise.all
                    // eslint-disable-next-line no-await-in-loop
                    results = results.concat(await this.getAllFilesWithin(file, startingDir));
                } else {
                    /* Is a file */
                    results.push(path.relative(startingDir, file));
                }
            }
            return results.map((path) => (path.indexOf("/") === 0 ? path.substring(1) : path));
        } catch (e) {
            const nodeError = NodeError.safeParse(e);
            // ENOTDIR: the path is a file, which has nothing within it.
            if (
                e instanceof Error &&
                nodeError.success &&
                (nodeError.data.code === "ENOENT" || nodeError.data.code === "ENOTDIR")
            ) {
                return [];
            }
            throw e;
        }
    }
}
