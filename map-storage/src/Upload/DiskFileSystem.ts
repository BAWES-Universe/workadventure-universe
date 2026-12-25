import path from "path";
import { randomUUID } from "node:crypto";
import type { Archiver } from "archiver";
import type { NextFunction, Response } from "express";
import * as fs from "fs-extra";
import type * as unzipper from "unzipper";
import { MapListService } from "../Services/MapListService";
import { FileNotFoundError } from "./FileNotFoundError";
import type { FileSystemInterface } from "./FileSystemInterface";
import { NodeError } from "./NodeError";

/** Temporary files made by a create-only write are named `.<uuid>.tmp`, in the folder of the file they become. */
const TEMP_PREFIX = ".";
const TEMP_SUFFIX = ".tmp";
const TEMP_NAME = /^\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

export class DiskFileSystem implements FileSystemInterface {
    public constructor(private baseDirectory: string) {}

    async deleteFiles(path: string): Promise<void> {
        const fullPath = this.getFullPath(path);
        if (await fs.pathExists(fullPath)) {
            if (path === "/" || path === "" || path === "./") {
                // Special case: if root dir, empty the directory but don't try to remove it (we might not have the right to do so)
                await fs.emptyDir(fullPath);
            } else {
                await fs.rm(fullPath, { recursive: true, force: true });
            }
        }
    }

    async deleteFilesExceptWAM(directory: string, filesFromZip: string[]): Promise<void> {
        try {
            const fullPath = this.getFullPath(directory);
            if (await fs.pathExists(fullPath)) {
                const files = await this.getAllFilesWithin(fullPath, fullPath);
                const promises: Promise<void>[] = [];
                for (const file of files) {
                    if (file.includes(".wam")) {
                        const tmjKey = file.slice().replace(".wam", ".tmj");
                        // do not delete existing .wam file if there's no new version in zip and .tmj file with the same name exists
                        if (filesFromZip.includes(tmjKey) && !filesFromZip.includes(file)) {
                            continue;
                        }
                    }
                    promises.push(fs.promises.unlink(path.resolve(fullPath, file)));
                }
                await Promise.all(promises);
            }
        } catch (error) {
            console.error(`[${new Date().toISOString()}]`, error);
        }
    }

    async exist(virtualPath: string): Promise<boolean> {
        const fullPath = this.getFullPath(virtualPath);
        return await fs.pathExists(fullPath);
    }

    async fileExists(virtualPath: string): Promise<boolean> {
        try {
            return (await fs.stat(this.getFullPath(virtualPath))).isFile();
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") {
                return false;
            }
            throw e;
        }
    }

    async writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean> {
        const fullPath = this.getFullPath(virtualPath);
        const dir = path.dirname(fullPath);
        await fs.mkdirp(dir);
        // Write the whole content to a temporary file in the same folder, then link it to its final name. A link
        // refuses (EEXIST) if the name is taken, decided by the file system, and the final name only ever appears with
        // its full content: a write that fails half-way (full disk) leaves no partial file that a later create-only
        // request would mistake for the real one.
        // The temporary name does not contain the file's own name: a valid name close to the file system's length limit
        // would otherwise be too long once a suffix is added, and an ordinary PUT works where this one would fail.
        const tempPath = path.join(dir, `${TEMP_PREFIX}${randomUUID()}${TEMP_SUFFIX}`);
        try {
            await fs.writeFile(tempPath, content, { encoding: "utf-8", flag: "wx" });
            try {
                await fs.link(tempPath, fullPath);
                return true;
            } catch (e) {
                const code = (e as NodeJS.ErrnoException).code;
                if (code === "EEXIST") {
                    return false;
                }
                if (
                    code === "EPERM" ||
                    code === "ENOTSUP" ||
                    code === "EOPNOTSUPP" ||
                    code === "EXDEV" ||
                    code === "ENOSYS"
                ) {
                    // This disk cannot hard-link (FAT/exFAT, some network mounts): fall back to an exclusive create
                    // (flag "wx"), which is still decided by the file system but is not atomic with the content.
                    return await this.writeExclusive(fullPath, content);
                }
                throw e;
            }
        } finally {
            try {
                await fs.rm(tempPath, { force: true });
            } catch (e) {
                // The create has already succeeded or failed on its own: a leftover temporary file never changes that.
                console.error(`[${new Date().toISOString()}] Could not remove temporary file ${tempPath}:`, e);
            }
        }
    }

    private async writeExclusive(fullPath: string, content: string): Promise<boolean> {
        let fd: number;
        try {
            // Flag "wx": fails if the path exists, decided by the file system. From here on this request owns the file.
            fd = await fs.open(fullPath, "wx");
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "EEXIST") {
                return false;
            }
            throw e;
        }
        try {
            await fs.writeFile(fd, content, { encoding: "utf-8" });
            return true;
        } catch (e) {
            // The write failed part-way (full disk): remove the partial file this request created, so a later
            // create-only request is not refused by a broken file.
            await this.removePartialFile(fullPath, fd);
            throw e;
        } finally {
            try {
                await fs.close(fd);
            } catch (closeError) {
                // The create has already succeeded or failed on its own: a failing close never changes that.
                console.error(`[${new Date().toISOString()}] Could not close ${fullPath}:`, closeError);
            }
        }
    }

    /**
     * Removes the partial file a failed exclusive create left, and only that file. Looking at the name and then removing
     * it are two steps another writer could slip between, so the name is first moved aside in one atomic step
     * (a rename takes whatever is at the name at that moment) and what was moved is then compared with the file this
     * request opened (same device and inode). Ours: it is deleted. Somebody else's: it is put back without ever
     * replacing a file that appeared meanwhile, and it is only deleted from its place aside once it is back, so
     * nobody else's data is lost. While it is aside a reader of that name gets "not found", and while it is copied back
     * a reader can see it incomplete; a plain overwrite-in-place upload that lands on the partial file in this window
     * is removed as ours (as before). This request's own identity is taken before the name is touched (if that fails,
     * nothing is moved); a moved file that cannot be looked at is treated as somebody else's and given back.
     */
    private async removePartialFile(fullPath: string, fd: number): Promise<void> {
        // Who we are is looked up BEFORE the name is touched: if it cannot be, nothing is moved at all (a partial file
        // may stay, which is better than hiding somebody else's complete one).
        let mine: { dev: number; ino: number };
        try {
            mine = await fs.fstat(fd);
        } catch (e) {
            console.error(
                `[${new Date().toISOString()}] Could not identify the file written to ${fullPath}; leaving it:`,
                e
            );
            return;
        }
        const asidePath = path.join(path.dirname(fullPath), `${TEMP_PREFIX}${randomUUID()}${TEMP_SUFFIX}`);
        try {
            await fs.rename(fullPath, asidePath);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
                console.error(`[${new Date().toISOString()}] Could not remove partial file ${fullPath}:`, e);
            }
            return;
        }
        try {
            // Only a clear "same file" lets it be deleted. If the moved file cannot be looked at, it is treated as
            // somebody else's: it is given back below, never deleted.
            let isOurs = false;
            try {
                const moved = await fs.stat(asidePath);
                isOurs = mine.dev === moved.dev && mine.ino === moved.ino;
            } catch (statError) {
                if ((statError as NodeJS.ErrnoException).code === "ENOENT") return;
                console.error(
                    `[${new Date().toISOString()}] Could not identify the moved-aside file for ${fullPath}; giving it back:`,
                    statError
                );
            }
            if (isOurs) {
                await fs.rm(asidePath, { force: true });
                return;
            }
            // Not ours (or not known to be): another writer replaced the partial file in the meantime. Give it back its
            // name, but only if the name is still free (exclusive create): a file written since is newer and stays.
            let restored: number | undefined;
            let restoreFailure: unknown;
            try {
                // Reading their file is part of giving it back: a read that fails (I/O error) takes the same
                // rename-back path below instead of leaving their file under a hidden temp name (Opus L1).
                const theirs = await fs.readFile(asidePath);
                restored = await fs.open(fullPath, "wx");
                await fs.writeFile(restored, theirs);
            } catch (restoreError) {
                if ((restoreError as NodeJS.ErrnoException).code !== "EEXIST") {
                    restoreFailure = restoreError;
                }
            }
            try {
                if (restoreFailure === undefined) {
                    await fs.rm(asidePath, { force: true });
                    return;
                }
                // Giving the file back failed (typically the full disk that made the write fail). Their complete file
                // is still the moved-aside original, so it is NOT deleted: it goes back under its name, replacing only
                // the truncated copy this attempt left there (checked by device and inode), or the free name.
                console.error(
                    `[${new Date().toISOString()}] Could not give ${fullPath} back by copying; restoring the original:`,
                    restoreFailure
                );
                let nameIsOurPartialCopy = false;
                let nameIsFree = false;
                try {
                    const current = await fs.stat(fullPath);
                    if (restored !== undefined) {
                        const copy = await fs.fstat(restored);
                        nameIsOurPartialCopy = copy.dev === current.dev && copy.ino === current.ino;
                    }
                } catch (statError) {
                    if ((statError as NodeJS.ErrnoException).code === "ENOENT") nameIsFree = true;
                    else throw statError;
                }
                if (nameIsOurPartialCopy || nameIsFree) {
                    await fs.rename(asidePath, fullPath);
                } else {
                    // Something else has taken the name since: that file is the newer one, the original is superseded.
                    await fs.rm(asidePath, { force: true });
                }
            } finally {
                if (restored !== undefined) await fs.close(restored).catch(() => undefined);
            }
        } catch (cleanupError) {
            if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") {
                // The other writer's complete file may still be under its hidden name: say where, so it can be found.
                console.error(
                    `[${new Date().toISOString()}] Could not remove partial file ${fullPath} (a file moved aside may remain at ${asidePath}):`,
                    cleanupError
                );
            }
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

        await fs.copy(fullPath, newFullPath, { recursive: true, errorOnExist: true });
    }

    async writeFile(zipEntry: unzipper.File, targetFilePath: string): Promise<void> {
        const fullPath = this.getFullPath(targetFilePath);
        const dir = path.dirname(fullPath);
        await fs.mkdirp(dir);

        const writeStream = fs.createWriteStream(fullPath, { flags: "w" });
        zipEntry.stream().pipe(writeStream);
        await new Promise((resolve, reject) => {
            writeStream.on("finish", resolve);
            writeStream.on("error", reject);
        });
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
            if (await fs.pathExists(fullPath)) {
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

    async readFileAsString(virtualPath: string): Promise<string> {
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

    async writeStringAsFile(virtualPath: string, content: string): Promise<void> {
        const fullPath = this.getFullPath(virtualPath);
        const dir = path.dirname(fullPath);
        await fs.mkdirp(dir);
        return fs.writeFile(fullPath, content, {
            encoding: "utf-8",
        });
    }

    async writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void> {
        const fullPath = this.getFullPath(virtualPath);
        const dir = path.dirname(fullPath);
        await fs.mkdirp(dir);
        return fs.writeFile(fullPath, Buffer.from(content), { encoding: "utf-8" });
    }

    archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void> {
        const fullPath = this.getFullPath(virtualPath);
        archiver.glob("**/*", { cwd: fullPath, ignore: MapListService.CACHE_NAME });
        return Promise.resolve();
    }

    async getAllFilesWithin(dir: string, startingDir: string): Promise<string[]> {
        try {
            let results: string[] = [];
            const list = await fs.promises.readdir(dir);
            for (let file of list) {
                // Temporary files of a create-only write in progress are not part of the store.
                if (TEMP_NAME.test(file)) continue;
                file = path.resolve(dir, file);
                let stat: fs.Stats;
                try {
                    // TODO: Optimize this by using a Promise.all
                    // eslint-disable-next-line no-await-in-loop
                    stat = await fs.promises.stat(file);
                } catch (statError) {
                    // An entry removed while the folder is listed (a write that has just finished, a delete) is skipped,
                    // never a reason to throw away what was already listed.
                    if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
                    throw statError;
                }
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
            if (e instanceof Error && nodeError.success && nodeError.data.code === "ENOENT") {
                return [];
            }
            throw e;
        }
    }
}
