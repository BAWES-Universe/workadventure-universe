import type { IncomingMessage } from "http";
import { randomUUID } from "crypto";
import path from "path";
import type { Readable } from "stream";
import type { ListObjectsV2CommandInput, ListObjectsV2CommandOutput, S3 } from "@aws-sdk/client-s3";
import {
    CopyObjectCommand,
    DeleteObjectCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    NoSuchKey,
    PutObjectCommand,
    S3ServiceException,
} from "@aws-sdk/client-s3";
import type { Archiver } from "archiver";
import type { NextFunction, Response } from "express";
import mime from "mime";
import type * as unzipper from "unzipper";
import pLimit from "p-limit";
import * as Sentry from "@sentry/node";
import { MapListService } from "../Services/MapListService";
import { s3UploadConcurrencyLimit } from "../Services/S3Client";
import { FileNotFoundError } from "./FileNotFoundError";
import { UnsafeUpdateError } from "./UnsafeUpdateError";
import type { FileSystemInterface, FileVersion } from "./FileSystemInterface";
import { isRecoveryCopy, RECOVERY_COPY } from "./RecoveryCopy";

/* eslint-disable no-await-in-loop */

function statusOf(error: unknown): number | undefined {
    return error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined;
}

// Carried by every object written here, and kept by copies and moves. A root upload removes only what has it.
const WRITTEN_HERE = { "written-by": "map-storage" };

/** An ETag without the quotes the store returns it in. */
function unquoted(etag: string | undefined): string | undefined {
    return etag?.replace(/^"(.*)"$/, "$1");
}

const PROBE_RETRY_MS = 60_000;
const ACCESS_PROOF_MS = 30_000;

export class S3FileSystem implements FileSystemInterface {
    // What the bucket does, as found by checkBucket. Until then assume it honours conditional writes.
    private ifMatch = true;
    private ifNoneMatch = true;
    // Ceph stores (Hetzner's among them) compare If-Match with the ETag without its quotes, and refuse it with them.
    private bareIfMatch = false;
    private missingIsForbidden = false;
    // Per folder: credentials can be limited to some of them, so access to one says nothing about another.
    private readonly refusalIsMissingUntil = new Map<string, number>();
    // Whether a whole check has seen the bucket refuse a second create. Unknown until then, and never assumed.
    // Whether a write naming the version it replaces was seen to be refused once that version is gone.
    private updatesOnce: boolean | undefined;
    private createsOnce: boolean | undefined;
    private checking: Promise<void> | undefined;
    private nextCheck: NodeJS.Timeout | undefined;
    // Where the last whole check could write: the root, or a folder for credentials limited to the map folders.
    private probeFolder = "";

    public constructor(private s3: S3, private bucketName: string) {}

    /**
     * Not every S3-compatible store supports conditional writes. Try each condition on a scratch key. Saving an existing
     * file goes on without a condition the store cannot do (as before conditions existed), and the gap is reported.
     * Creating a new file does not: see writeStringAsFileIfAbsent. An unreachable store proves nothing, so it is
     * checked again later.
     */
    checkBucket(folder = this.probeFolder): Promise<void> {
        this.checking ??= this.probeBucket(folder).finally(() => {
            this.checking = undefined;
        });
        return this.checking;
    }

    private async probeBucket(folder: string): Promise<void> {
        const target = { Bucket: this.bucketName, Key: `${folder}.conditional-write-probe-${randomUUID()}` };
        const put = (condition: { IfMatch?: string; IfNoneMatch?: string } = {}) =>
            this.s3.send(new PutObjectCommand({ ...target, ...condition, Body: "{}" }));
        const unsupported = (error: unknown) => statusOf(error) === 400 || statusOf(error) === 501;
        const problems: string[] = [];
        // Believed only once the whole check has passed: a store that fails part way through (failing credentials also
        // answer 403, a proxy can answer 400 once) must not change how anything is saved.
        let forbiddenIfMissing = false;
        let ifMatch = true;
        let ifNoneMatch = true;
        let bareIfMatch = false;
        try {
            try {
                await this.s3.send(new HeadObjectCommand(target));
            } catch (error) {
                if (statusOf(error) === 403) {
                    forbiddenIfMissing = true;
                    problems.push("answers 403 for a missing file (grant s3:ListBucket)");
                } else if (statusOf(error) !== 404) {
                    throw error;
                }
            }

            let written: string | undefined;
            try {
                written = (await put({ IfNoneMatch: "*" })).ETag;
            } catch (error) {
                if (!unsupported(error)) throw error;
                written = (await put()).ETag;
                ifNoneMatch = false;
                problems.push("rejects If-None-Match");
            }
            if (ifNoneMatch) {
                try {
                    await put({ IfNoneMatch: "*" });
                    problems.push("ignores If-None-Match");
                } catch (error) {
                    if (unsupported(error)) {
                        ifNoneMatch = false;
                        problems.push("rejects If-None-Match");
                    } else if (statusOf(error) !== 412 && statusOf(error) !== 409) {
                        throw error;
                    }
                }
            }

            const read = await this.s3.send(new GetObjectCommand(target));
            await read.Body?.transformToString();
            if (!written) problems.push("returns no ETag on write");
            if (!read.ETag) {
                ifMatch = false;
                problems.push("returns no ETag on read");
            } else {
                try {
                    await put({ IfMatch: '"00000000000000000000000000000000"' });
                    problems.push("ignores If-Match");
                } catch (error) {
                    if (unsupported(error)) {
                        ifMatch = false;
                        problems.push("rejects If-Match");
                    } else if (statusOf(error) !== 412) {
                        throw error;
                    }
                }
                if (ifMatch) {
                    const current = await this.s3.send(new HeadObjectCommand(target));
                    const takes = async (etag: string | undefined) => {
                        try {
                            await put({ IfMatch: etag });
                            return true;
                        } catch (error) {
                            if (!unsupported(error) && statusOf(error) !== 412) throw error;
                            return false;
                        }
                    };
                    if (!(await takes(current.ETag))) {
                        const bare = unquoted(current.ETag);
                        if (bare !== current.ETag && (await takes(bare))) {
                            bareIfMatch = true;
                            // The stale write has to be refused in the form that will be sent, too.
                            if (await takes("00000000000000000000000000000000")) problems.push("ignores If-Match");
                        } else {
                            ifMatch = false;
                            problems.push("refuses a current If-Match");
                        }
                    }
                }
            }

            this.probeFolder = folder;
            this.missingIsForbidden = forbiddenIfMissing;
            // Never back on while running: maps already open were read without an ETag and could not be saved again.
            this.ifMatch &&= ifMatch;
            this.ifNoneMatch = ifNoneMatch;
            this.bareIfMatch = bareIfMatch;
            this.createsOnce = ifNoneMatch && !problems.includes("ignores If-None-Match");
            this.updatesOnce = ifMatch && !problems.includes("ignores If-Match");
            clearTimeout(this.nextCheck);
            if (problems.length) {
                const blocked = [this.createsOnce ? "" : "created", this.updatesOnce ? "" : "updated"]
                    .filter(Boolean)
                    .join(" or ");
                const effect = blocked
                    ? `Room files cannot be ${blocked} until this is fixed.`
                    : "Saving continues with less protection.";
                const message = `Map storage bucket ${problems.join(", ")}. ${effect}`;
                console.error(`[${new Date().toISOString()}] ${message}`);
                Sentry.captureMessage(message, { level: "error", extra: { problems } });
            } else if (!this.ifMatch) {
                console.warn(
                    `[${new Date().toISOString()}] Bucket is fixed. Restart to save the map list with If-Match again.`
                );
            } else {
                console.info(`[${new Date().toISOString()}] Bucket supports conditional writes`);
            }
        } catch (error) {
            console.error("Could not check the bucket for conditional writes. Checking again later.", error);
            Sentry.captureException(error);
            clearTimeout(this.nextCheck);
            this.nextCheck = setTimeout(() => void this.checkBucket(), PROBE_RETRY_MS).unref();
        } finally {
            await this.s3.send(new DeleteObjectCommand(target)).catch((error: unknown) => {
                console.warn("Could not remove the bucket check's scratch key", target.Key, error);
            });
        }
    }

    /**
     * Checks the bucket until one check has passed. Credentials limited to the map folders cannot write at its root:
     * then the check is made where the file asked about is.
     */
    private async checkFor(key: string | undefined): Promise<void> {
        if (!this.createsOnce || !this.updatesOnce) await this.checkBucket();
        if (this.createsOnce === undefined && key?.includes("/")) {
            await this.checkBucket(key.slice(0, key.lastIndexOf("/") + 1));
        }
    }

    private isMissing(error: unknown): boolean {
        return statusOf(error) === 404 || (this.missingIsForbidden && statusOf(error) === 403);
    }

    /**
     * Where a missing file answers 403, so does a refused one. Only believe "missing" once a listing answers without
     * the key, and while a file we have just written beside it can still be read back.
     */
    private async confirmsMissing(error: unknown, key: string, forAnyone = false): Promise<boolean> {
        // A missing bucket or a failing gateway answers 404 too, and a HEAD says no more. Only a listing that answers,
        // without the key, shows the file is gone: its failure is thrown, as the store's.
        if (statusOf(error) === 404) return !(await this.isListed(key));
        if (statusOf(error) !== 403) return false;
        // A request anyone can send never makes us write: neither the bucket check nor the access check below.
        if (this.createsOnce === undefined && !forAnyone) await this.checkFor(key);
        // Not checked yet, so how the bucket answers for a missing key is unknown: the listing decides.
        if (!this.missingIsForbidden && !(forAnyone && this.createsOnce === undefined)) return false;
        // One file can be refused while its folder is not: only a listing without the key shows it is not there.
        if (!(await this.isUnlisted(key))) return false;
        // Beside the file asked about: credentials can be limited to the map folders.
        const folder = key.slice(0, key.lastIndexOf("/") + 1);
        // A file there that can be read is proof enough. Only an empty folder needs one written, and for anyone's
        // request the refusal stands instead.
        if (await this.readsBeside(folder, key)) return true;
        if (forAnyone) return false;
        const target = { Bucket: this.bucketName, Key: `${folder}.access-probe-${randomUUID()}` };
        try {
            await this.s3.send(new PutObjectCommand({ ...target, Body: "{}" }));
            await this.s3.send(new HeadObjectCommand(target));
            return true;
        } catch (probeError) {
            console.warn("Cannot tell a missing file from a refused one", probeError);
            return false;
        } finally {
            await this.s3.send(new DeleteObjectCommand(target)).catch((deleteError: unknown) => {
                console.warn("Could not remove the access check's scratch key", target.Key, deleteError);
            });
        }
    }

    private async readsBeside(folder: string, key: string): Promise<boolean> {
        try {
            const { Contents } = await this.s3.send(
                new ListObjectsV2Command({ Bucket: this.bucketName, Prefix: folder, Delimiter: "/", MaxKeys: 5 })
            );
            const beside = Contents?.find((object) => object.Key && object.Key !== key)?.Key;
            if (beside === undefined) return false;
            await this.s3.send(new HeadObjectCommand({ Bucket: this.bucketName, Key: beside }));
            return true;
        } catch {
            return false;
        }
    }

    async deleteFiles(path: string, removed?: (key?: string) => void): Promise<void> {
        if (!path.endsWith("/")) {
            // The path might be a single file
            if (await this.isFile(path)) {
                await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucketName, Key: path }));
                removed?.(path);
                return;
            }
        }

        let directory = path;

        if (!directory.endsWith("/")) {
            directory += "/";
        }

        // Delete all files in the S3 bucket
        let listObjectsResponse: ListObjectsV2CommandOutput;
        let continuationToken: string | undefined;
        do {
            const command: ListObjectsV2CommandInput = {
                Bucket: this.bucketName,
                MaxKeys: 1000,
                Prefix: directory,
                ContinuationToken: continuationToken,
            };

            listObjectsResponse = await this.s3.send(new ListObjectsV2Command(command));
            const objects = listObjectsResponse.Contents;

            if (objects && objects.length > 0) {
                await this.deleteBatch(objects, removed);
            }
            continuationToken = listObjectsResponse.NextContinuationToken;
        } while (listObjectsResponse.IsTruncated);
    }

    async isFile(path: string, inferred?: () => void): Promise<boolean> {
        try {
            await this.s3.send(new HeadObjectCommand({ Bucket: this.bucketName, Key: path }));
            return true;
        } catch (e) {
            if (e instanceof NoSuchKey) return false;
            if (await this.confirmsMissing(e, path)) {
                if (statusOf(e) === 403) inferred?.();
                return false;
            }
            throw e;
        }
    }

    private async deleteBatch(objects: { Key?: string }[], removed?: (key: string) => void) {
        const result = await this.s3.send(
            new DeleteObjectsCommand({
                Bucket: this.bucketName,
                Delete: { Objects: objects.map(({ Key }) => ({ Key })) },
            })
        );
        // S3 can return HTTP 200 for a partly failed batch.
        const failed = new Set(result.Errors?.map(({ Key }) => Key));
        for (const { Key } of objects) {
            if (Key && !failed.has(Key)) removed?.(Key);
        }
        if (failed.size) throw new Error(`S3 failed to delete ${failed.size} keys`);
    }

    async deleteFilesExceptWAM(
        directory: string,
        filesFromZip: string[],
        removed?: (key: string) => void
    ): Promise<void> {
        // The root is the empty prefix, and reaches all of a bucket that other things may share.
        const root = !directory;
        if (!root && !directory.endsWith("/")) {
            directory += "/";
        }

        // Delete all files in the S3 bucket
        const brought = new Set(filesFromZip);
        let listObjectsResponse: ListObjectsV2CommandOutput;
        let continuationToken: string | undefined;
        do {
            const command: ListObjectsV2CommandInput = {
                Bucket: this.bucketName,
                MaxKeys: 1000,
                Prefix: directory,
                ContinuationToken: continuationToken,
            };
            listObjectsResponse = await this.s3.send(new ListObjectsV2Command(command));
            const objects = listObjectsResponse.Contents;

            if (objects && objects.length > 0) {
                let filteredObjects = objects.filter((o) => {
                    // The map list is brought up to date after the upload: it keeps what still needs repairing.
                    if (root && o.Key === MapListService.CACHE_NAME) return false;
                    if (o.Key && RECOVERY_COPY.test(o.Key)) return false;
                    // What the ZIP brings under the same name is written over, never removed first.
                    if (o.Key && brought.has(o.Key.replace(directory, ""))) return false;
                    if (o.Key?.includes(".wam")) {
                        const wamKey = o.Key?.slice().replace(directory, "");
                        const tmjKey = wamKey.slice().replace(".wam", ".tmj");
                        // Keep the old WAM until its replacement is published under the edit lock.
                        if (filesFromZip.includes(tmjKey) || filesFromZip.includes(wamKey)) {
                            return false;
                        }
                    }
                    return true;
                });
                if (root) filteredObjects = await this.writtenHere(filteredObjects);
                if (filteredObjects.length > 0) {
                    await this.deleteBatch(filteredObjects, removed);
                }
            }
            continuationToken = listObjectsResponse.NextContinuationToken;
        } while (listObjectsResponse.IsTruncated);
    }

    private async writtenHere(objects: { Key?: string }[]): Promise<{ Key?: string }[]> {
        const limit = pLimit(30);
        let unread = 0;
        const results = await Promise.allSettled(
            objects.map((object) =>
                limit(async () => {
                    try {
                        const head = await this.s3.send(
                            new HeadObjectCommand({ Bucket: this.bucketName, Key: object.Key })
                        );
                        return head.Metadata?.["written-by"] === WRITTEN_HERE["written-by"] ? object : undefined;
                    } catch (error) {
                        // Gone already is what was wanted.
                        if (statusOf(error) === 404) return undefined;
                        // Refused (another service's file, or one encrypted with its own key): not shown to be
                        // ours, so it stays, and must not stop the upload.
                        if (statusOf(error) !== 403 && statusOf(error) !== 400) throw error;
                        unread++;
                        return undefined;
                    }
                })
            )
        );
        if (unread) {
            console.warn(`[${new Date().toISOString()}] Kept ${unread} files in the bucket that could not be read`);
        }
        return results.flatMap((result) => {
            if (result.status === "rejected") throw result.reason;
            return result.value ? [result.value] : [];
        });
    }

    async exist(virtualPath: string): Promise<boolean> {
        return (await this.listFiles(virtualPath)).length > 0;
    }

    async move(virtualPath: string, newVirtualPath: string): Promise<void> {
        return await this.moveInternal(virtualPath, newVirtualPath, true);
    }

    async copy(virtualPath: string, newVirtualPath: string): Promise<void> {
        return await this.moveInternal(virtualPath, newVirtualPath);
    }

    private async moveInternal(virtualPath: string, newVirtualPath: string, deletePrevious = false) {
        let isTruncated = true;
        let continuationToken: string | undefined = undefined;
        let result;
        while (isTruncated) {
            result = await this.s3.send(
                new ListObjectsV2Command({
                    Bucket: this.bucketName,
                    Prefix: virtualPath,
                    ContinuationToken: continuationToken,
                })
            );

            // Get the list of objects from the result
            const objects = result.Contents;

            const limit = pLimit(30);

            // Keep the directory lock until every outstanding copy/delete finishes.
            if (objects) {
                const requests = objects.map(async (object) => {
                    const objectKey = object.Key;

                    if (!objectKey) {
                        throw new Error("No key on object : " + JSON.stringify(object));
                    }

                    // A copy or a move takes the source itself and its descendants, never a sibling like a2/.
                    // An empty source is the bucket's root.
                    const prefix = virtualPath === "" || virtualPath.endsWith("/") ? virtualPath : virtualPath + "/";
                    if (virtualPath !== "" && objectKey !== virtualPath && !objectKey.startsWith(prefix)) return;
                    const target = newVirtualPath.replace(/\/$/, "");
                    // A later page of the root's listing shows what was already moved into the destination.
                    if (virtualPath === "" && target && objectKey.startsWith(target + "/")) return;
                    const targetObjectKey =
                        virtualPath === "" || objectKey !== virtualPath
                            ? (target ? target + "/" : "") + objectKey.slice(prefix.length)
                            : objectKey.replace(virtualPath, newVirtualPath);
                    await limit(async () => {
                        await this.s3.send(
                            new CopyObjectCommand({
                                Bucket: this.bucketName,
                                // S3 URL-decodes this header: spaces and non-English letters must be encoded.
                                CopySource: `${this.bucketName}/${objectKey
                                    .split("/")
                                    .map(encodeURIComponent)
                                    .join("/")}`,
                                Key: targetObjectKey,
                            })
                        );
                        if (deletePrevious) {
                            await this.s3.send(
                                new DeleteObjectCommand({
                                    Bucket: this.bucketName,
                                    Key: objectKey,
                                })
                            );
                        }
                    });
                });

                const results = await Promise.allSettled(requests);
                for (const entry of results) if (entry.status === "rejected") throw entry.reason;
            }

            // Check if there are more objects to list
            isTruncated = result.IsTruncated ?? false;
            continuationToken = result.NextContinuationToken;
        }
    }

    async writeFile(zipEntry: unzipper.File, targetFilePath: string): Promise<void> {
        await s3UploadConcurrencyLimit(async () => {
            await this.s3.send(
                new PutObjectCommand({
                    Bucket: this.bucketName,
                    Key: targetFilePath,
                    Body: await zipEntry.buffer(),
                    // TODO: the stream() + contentLength would be optimal, but it seems to fail with MinIO or other S3-compatible providers
                    //Body: zipEntry.stream(),
                    ContentType: mime.getType(targetFilePath) ?? undefined,
                    Metadata: WRITTEN_HERE,
                    //ContentLength: zipEntry.uncompressedSize,
                })
            );
        });
        return;
    }

    async listFiles(virtualDirectory: string, extension?: string): Promise<string[]> {
        let listObjectsResponse: ListObjectsV2CommandOutput;
        let continuationToken: string | undefined;
        const allObjects = [];
        do {
            const command: ListObjectsV2CommandInput = {
                Bucket: this.bucketName,
                MaxKeys: 1000,
                Prefix: virtualDirectory,
                ContinuationToken: continuationToken,
            };
            listObjectsResponse = await this.s3.send(new ListObjectsV2Command(command));
            const objects = listObjectsResponse.Contents;
            if (objects) {
                allObjects.push(...objects);
            }
            continuationToken = listObjectsResponse.NextContinuationToken;
        } while (listObjectsResponse.IsTruncated);

        const recordsPaths: string[] = allObjects.map((record) => record.Key ?? "") ?? [];
        if (extension) {
            return recordsPaths
                .filter((record) => path.extname(record) === extension)
                .map((record) => path.relative(virtualDirectory, record));
        }
        return recordsPaths.map((record) => path.relative(virtualDirectory, record));
    }

    serveStaticFile(virtualPath: string, res: Response, next: NextFunction): void {
        this.s3
            .getObject({ Bucket: this.bucketName, Key: virtualPath })
            .then((result) => {
                // Set the content type and content length headers
                res.set("Content-Type", result.ContentType);

                if (result.ContentLength) {
                    res.set("Content-Length", result.ContentLength.toString());
                }

                if (result.ETag) {
                    res.set("ETag", result.ETag);
                }

                if (result.Expires) {
                    res.set("Expires", result.Expires.toString());
                }

                // TODO assess this idea: REDIRECT TO THE BUCKET PUBLIC URL FOR MOST FILES EXCEPT .html files

                if (!result.Body) {
                    throw new Error("Missing body");
                }

                // Typescript doc is wrong in AWS: see: https://github.com/aws/aws-sdk-js-v3/issues/1877#issuecomment-755387549
                //eslint-disable-next-line @typescript-eslint/ban-ts-comment
                //@ts-ignore
                (result.Body as IncomingMessage).pipe(res);
            })
            .catch(async (err) => {
                if (await this.isNotFound(err, virtualPath)) {
                    // Refused, not "no such key": the file can still be there. The game server must not take this
                    // for proof that a room has no rules.
                    if (statusOf(err) === 403) res.set("X-Absence-Inferred", "1");
                    next();
                } else {
                    // Refused and not proven missing, yet nothing is listed under the name: a caller that knows
                    // another name for the file can try that one.
                    if (statusOf(err) === 403 && (await this.isUnlisted(virtualPath)))
                        Object.assign(err as object, { unlisted: true });
                    next(err);
                }
            });
    }

    // The game server takes "not found" for a room's file to mean there are no room rules to wait for. So only the
    // store's own "no such key" counts (a gateway or a missing bucket answers 404 too), or a refusal proven to be one.
    private async isNotFound(error: unknown, key: string): Promise<boolean> {
        if (error instanceof Error && (error.name === "NoSuchKey" || error.constructor.name === "NoSuchKey")) {
            return true;
        }
        if (!key.endsWith(".wam")) return this.isMissing(error);
        if (statusOf(error) !== 403) return false;
        // Anyone can ask for a file that is not there: one proof of access serves its folder for a while.
        const folder = key.slice(0, key.lastIndexOf("/") + 1);
        if (Date.now() < (this.refusalIsMissingUntil.get(folder) ?? 0)) return this.isUnlisted(key);
        const confirmed = await this.confirmsMissing(error, key, true).catch(() => false);
        if (confirmed) {
            if (this.refusalIsMissingUntil.size >= 1000) this.refusalIsMissingUntil.clear();
            this.refusalIsMissingUntil.set(folder, Date.now() + ACCESS_PROOF_MS);
        }
        return confirmed;
    }

    async readFileAsString(virtualPath: string, version?: FileVersion, readOnly?: boolean): Promise<string> {
        try {
            const file = await this.s3.getObject({ Bucket: this.bucketName, Key: virtualPath });

            if (!file.Body) {
                throw new Error("Missing body");
            }

            if (version) version.etag = file.ETag;
            return file.Body.transformToString("utf-8");
        } catch (e) {
            if (
                e instanceof NoSuchKey ||
                (!(readOnly && statusOf(e) === 403) && (await this.confirmsMissing(e, virtualPath)))
            ) {
                throw new FileNotFoundError((e as Error).message, {
                    cause: e as Error,
                });
            }
            throw e;
        }
    }

    async writeStringAsFile(virtualPath: string, content: string, version?: FileVersion): Promise<void> {
        // A room's file is only updated where the store was seen to refuse a stale write: without that, a map-storage
        // holding an older map could silently save it over a newer one.
        const room = version !== undefined && virtualPath.endsWith(".wam");
        if (room) await this.assertCanUpdate(virtualPath);
        // An old process flushing edits after a replacement must never fall back to an unconditional PUT.
        const condition = room || this.ifMatch ? version : undefined;
        if (condition && !condition.etag && !condition.absent) {
            throw new Error("Cannot update a map without its S3 ETag");
        }
        const written = await s3UploadConcurrencyLimit(() =>
            this.s3.send(
                new PutObjectCommand({
                    Bucket: this.bucketName,
                    Key: virtualPath,
                    Body: content,
                    IfMatch: this.bareIfMatch ? unquoted(condition?.etag) : condition?.etag,
                    // "Only if there is still none": another map-storage may have made it since it was looked for.
                    IfNoneMatch: version?.absent && this.ifNoneMatch ? "*" : undefined,
                    ContentType: mime.getType(virtualPath) ?? undefined,
                    Metadata: WRITTEN_HERE,
                })
            )
        );
        if (condition) condition.etag = written.ETag;
    }

    /** Throws unless the bucket was seen to refuse a stale write. A "no" is checked again: it may be fixed. */
    async assertCanUpdate(key: string): Promise<void> {
        if (!this.updatesOnce) await this.checkFor(key);
        if (this.updatesOnce) return;
        if (this.updatesOnce === undefined) {
            throw new Error("Map storage bucket has not been checked yet, so a room's file cannot be updated");
        }
        throw new UnsafeUpdateError(
            "Map storage bucket does not honour If-Match, so a room's file cannot be updated safely"
        );
    }

    async writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean> {
        const target = { Bucket: this.bucketName, Key: virtualPath };
        // Check the exact key too, since some S3-compatible servers ignore conditional writes.
        // A listing by prefix would also match map.wam.bak. Only a confirmed 404 permits a PUT.
        try {
            await this.s3.send(new HeadObjectCommand(target));
            return false;
        } catch (error) {
            if (statusOf(error) === 403 && this.createsOnce === undefined) await this.checkFor(virtualPath);
            if (!this.isMissing(error)) throw error;
        }

        // Another process can create and furnish the file between the HEAD and our PUT, and a PUT can arrive late.
        // Only the store can refuse it then. A recovery copy is named by its content, so a late one changes nothing.
        const copy = isRecoveryCopy(virtualPath);
        if (!copy) await this.assertCanCreate(virtualPath);
        // Where the store cannot refuse the PUT, a refused HEAD is not proof enough to write over a copy: list it.
        if (copy && !this.ifNoneMatch && (await this.isListed(virtualPath))) return false;

        try {
            await s3UploadConcurrencyLimit(() =>
                this.s3.send(
                    new PutObjectCommand({
                        ...target,
                        Body: content,
                        ContentType: mime.getType(virtualPath) ?? undefined,
                        Metadata: WRITTEN_HERE,
                        // Always sent for a room's file: only a copy is written where the store rejects it.
                        IfNoneMatch: !copy || this.ifNoneMatch ? "*" : undefined,
                    })
                )
            );
            return true;
        } catch (error) {
            if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) return false;
            throw error;
        }
    }

    /** True only once a listing has answered without the key: one that fails shows nothing. */
    private async isUnlisted(key: string): Promise<boolean> {
        return this.isListed(key).then(
            (listed) => !listed,
            (error: unknown) => {
                console.warn("Cannot tell a missing file from a refused one", error);
                return false;
            }
        );
    }

    private async isListed(key: string): Promise<boolean> {
        // The exact key sorts before anything it is the start of.
        const listed = await this.s3.send(
            new ListObjectsV2Command({ Bucket: this.bucketName, Prefix: key, MaxKeys: 1 })
        );
        return listed.Contents?.[0]?.Key === key;
    }

    /** Throws unless the bucket was seen to refuse a second create. A "no" is checked again: it may be fixed. */
    async assertCanCreate(key?: string): Promise<void> {
        await this.checkFor(key);
        if (this.createsOnce) return;
        throw new Error(
            this.createsOnce === undefined
                ? "Cannot create a new file yet: the bucket has not been checked for conditional writes. Try again."
                : 'Cannot create a new file safely: the bucket does not honour "If-None-Match: *".'
        );
    }

    async writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void> {
        await s3UploadConcurrencyLimit(() =>
            this.s3.send(
                new PutObjectCommand({
                    Bucket: this.bucketName,
                    Key: virtualPath,
                    Body: Buffer.from(content),
                    ContentType: mime.getType(virtualPath) ?? undefined,
                    Metadata: WRITTEN_HERE,
                })
            )
        );
        return;
    }

    async archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void> {
        // The root is the empty prefix: no key starts with "/".
        if (virtualPath && !virtualPath.endsWith("/")) {
            virtualPath += "/";
        }

        // Zip all files in the S3 bucket
        let listObjectsResponse: ListObjectsV2CommandOutput;
        let continuationToken: string | undefined;
        do {
            const command: ListObjectsV2CommandInput = {
                Bucket: this.bucketName,
                MaxKeys: 1000,
                Prefix: virtualPath,
                ContinuationToken: continuationToken,
            };
            listObjectsResponse = await this.s3.send(new ListObjectsV2Command(command));
            const objects = listObjectsResponse.Contents;

            if (objects) {
                for (const file of objects) {
                    const { Body } = await this.s3.send(
                        new GetObjectCommand({
                            Bucket: this.bucketName,
                            Key: file.Key,
                        })
                    );
                    if (!file.Key || !Body) {
                        throw new Error("Failed to get file from S3");
                    }
                    if (file.Key.endsWith("/")) {
                        // a directory. Let's bypass this.
                        continue;
                    }
                    if (file.Key.includes(MapListService.CACHE_NAME)) {
                        // we do not want cache file to be downloaded
                        continue;
                    }
                    archiver.append(Body as Readable, { name: file.Key.substring(virtualPath.length) });
                }
            }
            continuationToken = listObjectsResponse.NextContinuationToken;
        } while (listObjectsResponse.IsTruncated);
    }
}
