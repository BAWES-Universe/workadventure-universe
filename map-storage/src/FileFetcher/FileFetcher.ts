import path from "node:path";
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { mapPath, mapPathUsingDomain, storageDomain } from "../Services/PathMapper";
import type { FileSystemInterface } from "../Upload/FileSystemInterface";
import { isRecoveryCopy } from "../Upload/RecoveryCopy";
import { CACHE_CONTROL, USE_DOMAIN_NAME_IN_PATH } from "../Enum/EnvironmentVariable";
import { isWamRetryFromBack } from "./WamRetryToken";

const staticFileExtensions = ["png", "css", "js", "jpg", "jpeg", "ico", "svg", "html", "htm", "jpeg"];

// An SVG opened as a page (a map's "Open file", a new tab) could run code on this address. This rule only stops code:
// the picture draws the same, and browsers ignore it where an SVG is used as a picture.
export const SVG_NO_CODE_POLICY = "script-src 'none'; object-src 'none'";

// Uploaded documents and sounds (#1626) live in these folders at the top of the storage, under the domain's own folder
// where there is one. A folder of the same name deeper down, inside a map pack, is an ordinary folder.
const PRIVATE_UPLOAD = /^private\/(files|sounds)(\/|$)/i;
const PRIVATE_UPLOAD_UNDER_DOMAIN = /^([^/]+\/)?private\/(files|sounds)(\/|$)/i;

function isPrivateUpload(virtualPath: string): boolean {
    const slashed = virtualPath.replace(/\\/g, "/");
    // No real file is asked for with "..". Such a path counts as uploaded, since storage may tidy it in its own way.
    if (/(^|\/)\.\.(\/|$)/.test(slashed)) return true;
    const storagePath = path.posix.normalize(slashed).replace(/^\/+/, "");
    return (USE_DOMAIN_NAME_IN_PATH ? PRIVATE_UPLOAD_UNDER_DOMAIN : PRIVATE_UPLOAD).test(storagePath);
}

// The authenticator is passed in, so that serving files does not load the sign-in code with this module.
export function checkWam(fileSystem: FileSystemInterface, authenticate: RequestHandler) {
    return (req: Request, res: Response, next: NextFunction) => {
        if (req.path.includes("..") || req.hostname.includes("..")) {
            res.status(400).send("Invalid request");
            return;
        }
        res.set("Content-Type", "application/json");
        // Only callers with upload rights can bypass the editor after a lost PATCH reply.
        if (req.query._wamCheck === undefined || !req.headers.authorization) return next();

        res.set("Cache-Control", "no-store");
        const key = mapPath(req.path, req); // Use the same raw path and forwarded host as PATCH.
        authenticate(req, res, (error?: unknown) => {
            if (error) return next(error);
            fileSystem.serveStaticFile(key, res, (readError?: unknown) => {
                if (readError) return next(readError);
                // A miss is final. proxyFiles would decode the path and try a different key.
                res.status(404).end();
            });
        });
    };
}

// The editor's RPCs name a map by URL.hostname, which has no port: a forwarded host can carry one.
// The proxy has already removed the public path prefix from an HTTP request, unlike from the RPCs' full address.
function editorKey(req: Request): string {
    const hostname = storageDomain(req).split(",")[0].trim().replace(/:\d+$/, "").toLowerCase();
    return mapPathUsingDomain(req.path, hostname);
}

/** A room's WAM: the editor copy while there is one, else the file. */
export function serveWam(
    fileSystem: FileSystemInterface,
    editorCopy: (key: string) => object | undefined,
    confirmWithStore: (key: string) => Promise<void> = () => Promise.resolve(),
    mayConfirm: (value: unknown) => boolean = isWamRetryFromBack
): (req: Request, res: Response, next: NextFunction) => void {
    return (req, res, next) => {
        // The same key as the file, the map list and uploads: the forwarded host first.
        const key = mapPath(req.path, req);

        // Let's disable any kind of cache (we allow for a 5 seconds cache just to avoid spamming the server and
        // to allow a CDN to take over the load). 5 seconds is ok, because it is lower than the 30 seconds of
        // the command queue.
        res.setHeader("Cache-Control", "max-age=5");

        const serve = () => {
            // Maybe the map is already in memory (in case this map is edited by the current map storage)
            const wam = editorCopy(editorKey(req));
            if (wam) {
                res.send(wam);
            } else {
                // Let's load the map, but do not put it in memory (because it might become outdated if another
                // map-storage changes the map). The file under the host without its port comes first: it is the
                // one the editor loads and changes. Uploads through a proxy can have kept it with the port.
                let canonical = key;
                try {
                    canonical = editorKey(req);
                } catch {
                    // Not a host name: nothing is kept under it.
                }
                if (canonical === key) return fileSystem.serveStaticFile(key, res, next);
                fileSystem.serveStaticFile(canonical, res, (error?: unknown) => {
                    if (error && !(error as { unlisted?: boolean }).unlisted) return next(error);
                    // A refusal is still the answer where the other name has no file either.
                    fileSystem.serveStaticFile(key, res, (second?: unknown) => next(second ?? error));
                });
            }
        };

        if (req.query._wamRetry === undefined || !mayConfirm(req.query._wamRetry)) return serve();
        // Back's last check before it applies a recovered room's rules: the copy in memory must not be older than
        // the file another map-storage may just have saved.
        confirmWithStore(editorKey(req)).then(serve).catch(next);
    };
}

export function proxyFiles(fileSystem: FileSystemInterface) {
    return (req: Request, res: Response, next: NextFunction) => {
        const unescapedPath = decodeURIComponent(req.path.replace(/\+/g, " "));
        const virtualPath = mapPath(unescapedPath, req);

        // Uploaded documents and sounds need the map's token, judged by the path the file system opens.
        const privateUpload = isPrivateUpload(virtualPath);
        if (privateUpload && res.locals.mapTokenChecked !== true) {
            next();
            return;
        }

        const fileName = req.path.split("/").pop();

        if (fileName) {
            // Use a regular expression to check if the file has a unique alphanumeric identifier of length between 6 and 32 characters in its name, and capture the file extension
            const regex = /[.-]([a-f0-9]{8})\.([a-z]{2,4})$/i;
            const match = fileName.match(regex);

            // Regular expression to match a UUID (used by WorkAdventure uploaded assets)
            const regexUuid = /([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}).*\.([a-z]{2,4})/i;
            const matchUuid = fileName.match(regexUuid);

            // Check if the regular expression matched and the file extension is one of the common static file extensions
            if (match && staticFileExtensions.includes(match[2])) {
                // Set the cache-control header to cache the file forever
                res.set("Cache-Control", "public, max-age=31536000, immutable");
            } else if (matchUuid && staticFileExtensions.includes(matchUuid[2])) {
                // Set the cache-control header to cache the file forever
                res.set("Cache-Control", "public, max-age=31536000, immutable");
            } else {
                res.set("Cache-control", CACHE_CONTROL);
            }
        }

        // An uploaded document or sound is for its reader alone: no shared cache keeps it, and the browser asks again.
        if (privateUpload) {
            res.set("Cache-Control", "private, no-cache");
        }

        // The file system resolves "x.svg/", "x.svg/." and "dir/../x.svg" to the SVG: so the rules look at that form.
        const resolvedPath = path.posix.normalize(unescapedPath).replace(/\/+$/, "");
        // Copies kept for manual recovery can hold what an editor replaced or never published.
        if (isRecoveryCopy(resolvedPath)) {
            res.set("Cache-Control", "no-store");
            res.status(404).end();
            return;
        }
        if (/\.svgz?$/i.test(resolvedPath)) {
            res.set("Content-Security-Policy", SVG_NO_CODE_POLICY);
        }

        fileSystem.serveStaticFile(virtualPath, res, next);
    };
}

// Last in the chain: nothing served the request, so it ends in "not found". proxyFiles may already have marked it
// "keep for a year"; a file that is not there yet, like a new upload asked for before it is written, must not keep
// its "not found" for a year, or the browser never asks again.
export function noStoreWhenNotServed(req: Request, res: Response, next: NextFunction): void {
    res.set("Cache-Control", "no-store");
    next();
}

// The same for a request that ended in an error.
export function noStoreOnError(err: unknown, req: Request, res: Response, next: NextFunction): void {
    if (!res.headersSent) {
        res.set("Cache-Control", "no-store");
    }
    next(err);
}
