import type { Archiver } from "archiver";
import type { NextFunction, Response } from "express";
import type * as unzipper from "unzipper";

export interface FileSystemInterface {
    /** Report each deleted key, or no argument for a successfully removed disk tree. */
    deleteFiles(path: string, removed?: (key?: string) => void): Promise<void>;

    deleteFilesExceptWAM(directory: string, filesFromZip: string[], removed?: (key: string) => void): Promise<void>;

    writeFile(zipEntry: unzipper.File, targetFilePath: string): Promise<void>;

    exist(virtualPath: string): Promise<boolean>;

    /** Exact key only. A storage failure must reject, never count as absence. */
    isFile(virtualPath: string): Promise<boolean>;

    move(virtualPath: string, newVirtualPath: string): Promise<void>;

    copy(virtualPath: string, newVirtualPath: string): Promise<void>;

    serveStaticFile(virtualPath: string, res: Response, next: NextFunction): void;

    readFileAsString(virtualPath: string): Promise<string>;

    listFiles(virtualDirectory: string, extension?: string): Promise<string[]>;

    writeStringAsFile(virtualPath: string, content: string): Promise<void>;

    /** The store decides at write time. Returns false if another copy already exists. */
    writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean>;

    archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void>;

    writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void>;
}
