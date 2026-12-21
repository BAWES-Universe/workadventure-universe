import type { IncomingMessage } from "http";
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
import { MapListService } from "../Services/MapListService";
import { s3UploadConcurrencyLimit } from "../Services/S3Client";
import { FileNotFoundError } from "./FileNotFoundError";
import type { FileSystemInterface, FileVersion } from "./FileSystemInterface";

/* eslint-disable no-await-in-loop */

export class S3FileSystem implements FileSystemInterface {
    public constructor(private s3: S3, private bucketName: string) {}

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

    async isFile(path: string): Promise<boolean> {
        try {
            await this.s3.send(new HeadObjectCommand({ Bucket: this.bucketName, Key: path }));
            return true;
        } catch (e) {
            if (e instanceof NoSuchKey || (e instanceof S3ServiceException && e.$metadata.httpStatusCode === 404)) {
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
                const filteredObjects = objects.filter((o) => {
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
                if (filteredObjects.length > 0) {
                    await this.deleteBatch(filteredObjects, removed);
                }
            }
            continuationToken = listObjectsResponse.NextContinuationToken;
        } while (listObjectsResponse.IsTruncated);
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

                    // The move lock covers the source itself and its descendants, never a sibling like a2/.
                    const prefix = virtualPath.endsWith("/") ? virtualPath : virtualPath + "/";
                    if (deletePrevious && objectKey !== virtualPath && !objectKey.startsWith(prefix)) return;
                    const targetObjectKey =
                        deletePrevious && objectKey !== virtualPath
                            ? newVirtualPath.replace(/\/$/, "") + "/" + objectKey.slice(prefix.length)
                            : objectKey.replace(virtualPath, newVirtualPath);
                    await limit(async () => {
                        await this.s3.send(
                            new CopyObjectCommand({
                                Bucket: this.bucketName,
                                CopySource: `${this.bucketName}/${objectKey}`,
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
            .catch((err) => {
                if (err instanceof Error && err.constructor.name === "NoSuchKey") {
                    next();
                } else {
                    next(err);
                }
            });
    }

    async readFileAsString(virtualPath: string, version?: FileVersion): Promise<string> {
        try {
            const file = await this.s3.getObject({ Bucket: this.bucketName, Key: virtualPath });

            if (!file.Body) {
                throw new Error("Missing body");
            }

            if (version) version.etag = file.ETag;
            return file.Body.transformToString("utf-8");
        } catch (e) {
            if (e instanceof NoSuchKey) {
                throw new FileNotFoundError(e.message, {
                    cause: e,
                });
            }
            throw e;
        }
    }

    async writeStringAsFile(virtualPath: string, content: string, version?: FileVersion): Promise<void> {
        // An old process flushing edits after a replacement must never fall back to an unconditional PUT.
        if (version && !version.etag) throw new Error("Cannot update a map without its S3 ETag");
        const written = await s3UploadConcurrencyLimit(() =>
            this.s3.send(
                new PutObjectCommand({
                    Bucket: this.bucketName,
                    Key: virtualPath,
                    Body: content,
                    IfMatch: version?.etag,
                    ContentType: mime.getType(virtualPath) ?? undefined,
                })
            )
        );
        if (version) version.etag = written.ETag;
    }

    async writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean> {
        const target = { Bucket: this.bucketName, Key: virtualPath };
        // Check the exact key too, since some S3-compatible servers ignore conditional writes.
        // A listing by prefix would also match map.wam.bak. Only a confirmed 404 permits a PUT.
        try {
            await this.s3.send(new HeadObjectCommand(target));
            return false;
        } catch (error) {
            if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) throw error;
        }

        try {
            await s3UploadConcurrencyLimit(() =>
                this.s3.send(
                    new PutObjectCommand({
                        ...target,
                        Body: content,
                        ContentType: mime.getType(virtualPath) ?? undefined,
                        // This condition protects against another process creating the file after our HEAD.
                        IfNoneMatch: "*",
                    })
                )
            );
            return true;
        } catch (error) {
            if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) return false;
            throw error;
        }
    }

    async writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void> {
        await s3UploadConcurrencyLimit(() =>
            this.s3.send(
                new PutObjectCommand({
                    Bucket: this.bucketName,
                    Key: virtualPath,
                    Body: Buffer.from(content),
                    ContentType: mime.getType(virtualPath) ?? undefined,
                })
            )
        );
        return;
    }

    async archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void> {
        if (!virtualPath.endsWith("/")) {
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
