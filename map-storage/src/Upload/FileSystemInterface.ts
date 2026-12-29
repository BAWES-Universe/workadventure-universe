import type { Archiver } from "archiver";
import type { NextFunction, Response } from "express";
import type * as unzipper from "unzipper";

/** Opaque S3 validator for read-modify-write. Disk uses the in-process edit lock. */
// What a conditional write compares with: the version that was read, or that there was no file.
export type FileVersion = { etag?: string; absent?: boolean };

export interface FileSystemInterface {
    /** Report each deleted key, or no argument for a successfully removed disk tree. */
    deleteFiles(path: string, removed?: (key?: string) => void): Promise<void>;

    deleteFilesExceptWAM(directory: string, filesFromZip: string[], removed?: (key: string) => void): Promise<void>;

    writeFile(zipEntry: unzipper.File, targetFilePath: string): Promise<void>;

    exist(virtualPath: string): Promise<boolean>;

    /**
     * Exact key only. A storage failure must reject, never count as absence. Some stores answer a missing file as a
     * refused one: `inferred` is called when "false" rests on such an answer.
     */
    isFile(virtualPath: string, inferred?: () => void): Promise<boolean>;

    move(virtualPath: string, newVirtualPath: string): Promise<void>;

    /** Whether two files hold the same bytes. */
    sameContent(virtualPath: string, otherVirtualPath: string): Promise<boolean>;

    copy(virtualPath: string, newVirtualPath: string): Promise<void>;

    serveStaticFile(virtualPath: string, res: Response, next: NextFunction): void;

    /**
     * With readOnly, nothing is written to tell a missing file from a refused one: a refusal is thrown as it is.
     * For reads that anyone's request can start.
     */
    readFileAsString(virtualPath: string, version?: FileVersion, readOnly?: boolean): Promise<string>;

    listFiles(virtualDirectory: string, extension?: string): Promise<string[]>;

    writeStringAsFile(virtualPath: string, content: string, version?: FileVersion): Promise<void>;

    /** Throws where writeStringAsFileIfAbsent cannot be trusted, so a caller can stop before changing anything. */
    assertCanCreate(key?: string): Promise<void>;

    /** Throws where a room's file cannot be replaced safely, so a caller can stop before changing anything. */
    assertCanUpdate(key: string): Promise<void>;

    /** The store decides at write time. Returns false if another copy already exists, throws where it cannot decide. */
    writeStringAsFileIfAbsent(virtualPath: string, content: string): Promise<boolean>;

    archiveDirectory(archiver: Archiver, virtualPath: string): Promise<void>;

    writeByteArrayAsFile(virtualPath: string, content: Uint8Array): Promise<void>;
}
