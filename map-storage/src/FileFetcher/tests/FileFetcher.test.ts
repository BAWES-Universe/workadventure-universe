import { once } from "node:events";
import { S3 } from "@aws-sdk/client-s3";
import type { NextFunction, Request, Response } from "express";
import express from "express";
import passport from "passport";
import { describe, it, vi, expect } from "vitest";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
    process.env.ENABLE_BEARER_AUTHENTICATION = "true";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
});

import { passportAuthenticator, passportStrategies } from "../../Services/Authentication";
import type { FileSystemInterface } from "../../Upload/FileSystemInterface";
import { S3FileSystem } from "../../Upload/S3FileSystem";
import { checkWam, noStoreOnError, noStoreWhenNotServed, proxyFiles, SVG_NO_CODE_POLICY } from "../FileFetcher";

it("checks only the exact S3 key after PATCH even when the decoded key exists", async () => {
    const app = express();
    const keys: string[] = [];
    const files = new Map([["room one.wam", { mapUrl: "other.tmj" }]]);
    app.get("/bucket/:key", (req, res) => {
        keys.push(req.params.key);
        const file = files.get(req.params.key);
        if (file) res.json(file);
        else res.status(404).type("xml").send("<Error><Code>NoSuchKey</Code></Error>");
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const s3 = new S3({
        endpoint,
        region: "us-east-1",
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
        forcePathStyle: true,
        maxAttempts: 1,
    });
    try {
        const storage = new S3FileSystem(s3, "bucket");
        for (const strategy of passportStrategies) passport.use(strategy);
        app.use(passport.initialize());
        app.get(/.*\.wam$/, checkWam(storage, passportAuthenticator));
        app.use(proxyFiles(storage));

        const url = `${endpoint}/room%20one.wam?_wamCheck=1`;
        const headers = { Authorization: "Bearer test" };
        expect((await fetch(url, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
        const missing = await fetch(url, { headers });
        expect(missing.status).toBe(404);
        expect(missing.headers.get("Cache-Control")).toBe("no-store");
        expect(keys).toEqual(["room%20one.wam"]);

        files.set("room%20one.wam", { mapUrl: "exact.tmj" });
        const exact = await fetch(url, { headers });
        expect(exact.headers.get("Cache-Control")).toBe("no-store");
        expect(await exact.json()).toEqual({ mapUrl: "exact.tmj" });
    } finally {
        s3.destroy();
        server.close();
        server.closeAllConnections();
    }
});

function serve(
    path: string,
    found = true,
    mapTokenChecked = true,
    fetch = proxyFiles
): { headers: Record<string, string>; served: string[] } {
    const headers: Record<string, string> = {};
    const served: string[] = [];
    const fileSystem = {
        serveStaticFile: (virtualPath: string, _res: Response, next: NextFunction) => {
            served.push(virtualPath);
            // Nothing else in the chain serves it: the request ends in "not found", as in index.ts.
            if (!found) noStoreWhenNotServed(req, res, () => undefined);
        },
    } as unknown as FileSystemInterface;
    const req = { path, hostname: "localhost", headers: {} } as unknown as Request;
    const res = {
        headersSent: false,
        locals: { mapTokenChecked },
        set: (name: string, value: string) => {
            headers[name.toLowerCase()] = value;
        },
    } as unknown as Response;
    fetch(fileSystem)(req, res, (() => undefined) as NextFunction);
    return { headers, served };
}

describe("proxyFiles", () => {
    it("serves an uploaded document or sound only after the map token was checked", () => {
        for (const path of ["/private/files/notes.pdf", "/private/sounds/bell.mp3"]) {
            expect(serve(path, true, false).served).toEqual([]);
            expect(serve(path).served).toEqual([path.slice(1)]);
        }
        expect(serve("/maps/office.tmj", true, false).served).toEqual(["maps/office.tmj"]);
    });

    it("treats a folder of the same name inside a map pack as an ordinary folder", () => {
        const { headers, served } = serve("/maps/office/private/files/tiles.png", true, false);
        expect(served).toEqual(["maps/office/private/files/tiles.png"]);
        expect(headers["cache-control"]).not.toContain("private");
    });

    it.each(["/private/files/photo-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0.png", "/private/sounds/bell.mp3"])(
        "keeps %s out of shared caches",
        (path) => {
            expect(serve(path).headers["cache-control"]).toBe("private, no-cache");
        }
    );

    it.each(["/..%2Fprivate/files/notes.pdf", "//..%2Fmaps/office.tmj", "/maps%2F..%2Foffice.tmj"])(
        'serves %s only with the map token, as any path with ".."',
        (path) => {
            expect(serve(path, true, false).served).toEqual([]);
            expect(serve(path).headers["cache-control"]).toBe("private, no-cache");
        }
    );

    it("does the same with domain folders on", async () => {
        vi.resetModules();
        vi.stubEnv("USE_DOMAIN_NAME_IN_PATH", "true");
        const { proxyFiles: underDomain } = await import("../FileFetcher");
        const ask = (path: string, checked: boolean) => serve(path, true, checked, underDomain).served;
        for (const path of ["/private/files/notes.pdf", "/..%2F..%2Flocalhost%2Fprivate/files/notes.pdf"]) {
            expect(ask(path, false)).toEqual([]);
        }
        expect(ask("/private/files/notes.pdf", true)).toEqual(["localhost/private/files/notes.pdf"]);
        expect(ask("/maps/office/private/files/tiles.png", false)).toEqual([
            "localhost/maps/office/private/files/tiles.png",
        ]);
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it("serves an SVG with a rule that stops its code", () => {
        const { headers, served } = serve("/private/files/logo-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0.svg");
        expect(headers["content-security-policy"]).toBe(SVG_NO_CODE_POLICY);
        expect(served).toEqual(["private/files/logo-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0.svg"]);
    });

    it("finds the SVG whatever the case of its extension or an encoded dot", () => {
        expect(serve("/private/files/Logo.SVG").headers["content-security-policy"]).toBe(SVG_NO_CODE_POLICY);
        expect(serve("/private/files/logo%2Esvg").headers["content-security-policy"]).toBe(SVG_NO_CODE_POLICY);
        expect(serve("/maps/drawing.svgz").headers["content-security-policy"]).toBe(SVG_NO_CODE_POLICY);
    });

    it.each([
        "/maps/x.svg/",
        "/maps/x.svg//",
        "/maps/x.svg/.",
        "/maps/x.svg/./",
        "/maps/dir/../x.svg",
        "/maps/x%2Esvg%2F",
    ])("finds the SVG asked for as %s", (path) => {
        expect(serve(path).headers["content-security-policy"]).toBe(SVG_NO_CODE_POLICY);
    });

    it.each([
        "/private/files/notes-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0.pdf",
        "/private/files/photo.png",
        "/maps/office/map.wam",
        "/maps/office/script.js",
        "/maps/office/page.html",
        "/maps/office/tiles.svg.png",
    ])("leaves %s exactly as before", (path) => {
        const { headers } = serve(path);
        expect(headers["content-security-policy"]).toBeUndefined();
    });

    it("caches an uploaded picture for a year once it is there", () => {
        const { headers } = serve("/u/w/entities/0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0-arcade.png");
        expect(headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    });

    it("does not cache a picture that is not there yet, so the browser asks again", () => {
        const { headers } = serve("/u/w/entities/0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0-arcade.png", false);
        expect(headers["cache-control"]).toBe("no-store");
    });

    it("does not cache a request that ended in an error", () => {
        const headers: Record<string, string> = {};
        const res = {
            headersSent: false,
            set: (name: string, value: string) => {
                headers[name.toLowerCase()] = value;
            },
        } as unknown as Response;
        const error = new Error("storage down");
        let passedOn: unknown;
        noStoreOnError(error, {} as Request, res, ((err: unknown) => (passedOn = err)) as NextFunction);
        expect(headers["cache-control"]).toBe("no-store");
        expect(passedOn).toBe(error);
    });
});

it.each([
    "/world/room/map.wam.unsaved-0123456789ab.bak",
    "/world/room/map.wam.replaced-0123456789ab.bak",
    "/world/room/map.wam.replaced-0123456789ab%2Ebak",
    "/world/room/map.wam.unsaved-0123456789ab.bak/.",
    `/world/room/map.wam.unsaved-${"0123456789abcdef".repeat(4)}.bak`,
    `/world/room/map.wam.replaced-${"0123456789abcdef".repeat(4)}.bak`,
])("does not serve a copy kept for manual recovery: %s", (path) => {
    const served: string[] = [];
    const status = vi.fn().mockReturnValue({ end: vi.fn() });
    const fileSystem = {
        serveStaticFile: (virtualPath: string) => served.push(virtualPath),
    } as unknown as FileSystemInterface;

    proxyFiles(fileSystem)(
        { path, hostname: "localhost", headers: {} } as unknown as Request,
        { set: vi.fn(), status } as unknown as Response,
        () => undefined
    );

    expect(served).toEqual([]);
    expect(status).toHaveBeenCalledWith(404);
});

it("still serves another .bak file", () => {
    expect(serve("/world/room/map.wam.bak").served).toEqual(["world/room/map.wam.bak"]);
});
