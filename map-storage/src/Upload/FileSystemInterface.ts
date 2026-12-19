import type { Archiver } from "archiver";
import type { NextFunction, Response } from "express";
import type * as unzipper from "unzipper";

export interface FileSystemInterface {
    deleteFiles(path: string): Promise<void>;

    deleteFilesExceptWAM(directory: string, filesFromZip: string[]): Promise<void>;

    writeFile(zipEntry: unzipper.File, targetFilePath: string): Promise<void>;

    exist(virtualPath: string): Promise<boolean>;

    /** Whether exactly this file exists (not a longer name that starts with it, and not a directory). */
    fileExists(virtualPath: string): Promise<boolean>;

    /**
     * Writes the file only if it does not exist yet, as one step in the store (a new file on disk; an S3 conditional
     * put). Returns false, and writes nothing, when the file was already there.
     */
    writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean>;

    move(virtualPath: string, newVirtualPath: string): Promise<void>;

    copy(virtualPath: string, newVirtualPath: string): Promise<void>;

    serveStaticFile(virtualPath: string, res: Response, next: NextFunction): void;

    readFileAsString(virtualPath: string): Promise<string>;

    listFiles(virtualDirectory: string, extension?: string): Promise<string[]>;

    writeStringAsFile(virtualPath: string, content: string): Promise<void>;

    archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void>;

    writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void>;
}
