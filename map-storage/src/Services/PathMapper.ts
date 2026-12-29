import path from "node:path";
import type { Request } from "express";
import { PATH_PREFIX, USE_DOMAIN_NAME_IN_PATH } from "../Enum/EnvironmentVariable";
import { hasS3Bucket } from "./S3Client";

/**
 * Maps a path to the storage path.
 * The returned value never starts with "/".
 */
export function mapPath(filePath: string, req: Request): string {
    return mapPathUsingDomain(filePath, storageDomain(req));
}

/** The host component used to namespace both map files and their generated map list. */
export function storageDomain(req: Request): string {
    return req.headers["x-forwarded-host"]?.toString() ?? req.hostname;
}

export function mapPathUsingDomainWithPrefix(filePath: string, domain: string): string {
    if (PATH_PREFIX) {
        if (filePath.startsWith(PATH_PREFIX)) {
            filePath = filePath.replace(PATH_PREFIX, "");
        }
    }
    return mapPathUsingDomain(filePath, domain);
}

export function mapPathUsingDomain(filePath: string, domain: string): string {
    if (filePath.startsWith("/")) {
        filePath = filePath.substring(1);
    }
    if (USE_DOMAIN_NAME_IN_PATH) {
        if (domain.includes("..") || domain.includes("/")) {
            throw new Error("Invalid host name provided");
        }
        return path.normalize(domain + "/" + filePath);
    }
    // Disk aliases must resolve to the same loaded WAM and lock. S3 treats repeated slashes as distinct keys.
    if (filePath.endsWith(".wam") && !hasS3Bucket()) {
        return path.posix.normalize(filePath).replace(/^\/+/, "");
    }
    return filePath;
}
