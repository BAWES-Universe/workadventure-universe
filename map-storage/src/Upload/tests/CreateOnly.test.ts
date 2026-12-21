import { once } from "node:events";
import { promises as fs } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S3 } from "@aws-sdk/client-s3";

const { getGameMap, refresh } = vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
    return { getGameMap: vi.fn(), refresh: vi.fn().mockResolvedValue(undefined) };
});
vi.mock("../../Services/Authentication", () => ({
    passportAuthenticator: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../Services/UploadDetector", () => ({ uploadDetector: { refresh } }));
vi.mock("../../MapsManager", () => ({ mapsManager: { getGameMap, clearAfterUpload: vi.fn() } }));
vi.mock("../../fileSystem", () => ({ fileSystem: {} }));

import { mapsManager } from "../../MapsManager";
import type { MapListService } from "../../Services/MapListService";
import { UploadController } from "../UploadController";
import { DiskFileSystem } from "../DiskFileSystem";
import { S3FileSystem } from "../S3FileSystem";

const key = "rooms/a/map.wam";
const blank = { version: "2.0.0", mapUrl: "./map.tmj", areas: [], entities: {}, entityCollections: [] };
let server: Server;
async function listen(app: express.Express) {
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    return `http://127.0.0.1:${address.port}`;
}
afterEach(() => {
    server.close();
    server.closeAllConnections();
});

describe("WAM writes", () => {
    let directory: string;
    let disk: DiskFileSystem;
    let url: string;
    const updateWAMFileInCache = vi.fn().mockResolvedValue(undefined);
    beforeEach(async () => {
        vi.clearAllMocks();
        directory = await mkdtemp(path.join(os.tmpdir(), "create-only-"));
        disk = new DiskFileSystem(directory);
        const app = express();
        app.use(express.json({ type: ["application/json", "application/json-patch+json"] }));
        new UploadController(app, disk, { updateWAMFileInCache } as unknown as MapListService);
        url = `${await listen(app)}/${key}`;
    });
    afterEach(async () => rm(directory, { force: true, recursive: true }));

    function put(mapUrl: string, extraHeaders: Record<string, string> = { "If-None-Match": "*" }) {
        return fetch(url, {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...extraHeaders },
            body: JSON.stringify({ ...blank, mapUrl }),
        });
    }

    it("leaves the existing bytes and editor cache untouched when a late create arrives", async () => {
        const edited = JSON.stringify(
            {
                ...blank,
                entities: { chair: { x: 12, y: 8, prefabRef: { id: "chair", collectionName: "office" } } },
                areas: [{ id: "1", name: "portal", x: 0, y: 0, width: 32, height: 32, visible: true, properties: [] }],
            },
            null,
            2
        );
        await disk.writeStringAsFile(key, edited);
        expect((await put("./blank.tmj")).status).toBe(412);
        expect(await disk.readFileAsString(key)).toBe(edited);
        expect(refresh).not.toHaveBeenCalled();
        expect(updateWAMFileInCache).not.toHaveBeenCalled();
    });

    it.each([true, false])("patches only the URL on the latest copy (loaded: %s)", async (loaded) => {
        const latest = {
            ...blank,
            lastCommandId: "edit",
            entities: { chair: { x: 12, y: 8, prefabRef: { id: "chair", collectionName: "office" } } },
            areas: [
                {
                    id: "1",
                    name: "portal",
                    x: 0,
                    y: 0,
                    width: 32,
                    height: 32,
                    visible: true,
                    properties: [{ id: "door", type: "exit", url: "./next.wam", areaName: "start" }],
                },
            ],
            vendor: { extra: true },
            extraField: "leave alone",
        };
        await disk.writeStringAsFile(key, JSON.stringify(loaded ? blank : latest));
        if (loaded) getGameMap.mockReturnValueOnce({ getWam: () => latest });
        const response = await fetch(loaded ? url.replace("rooms/a", "rooms//a") : url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "./new.tmj" }]),
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(await disk.readFileAsString(key))).toEqual({ ...latest, mapUrl: "./new.tmj" });
        expect(getGameMap).toHaveBeenCalledWith(key);
        expect(mapsManager.clearAfterUpload).toHaveBeenCalledWith(key);
    });

    it("refuses to replace a loaded map even if its file is currently absent", async () => {
        getGameMap.mockReturnValueOnce({ getWam: () => blank });
        expect((await put("./blank.tmj")).status).toBe(412);
        expect(await disk.exist(key)).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
    });

    it("applies the same condition to multipart uploads", async () => {
        await disk.writeStringAsFile(key, "edited");
        const body = new FormData();
        body.append("file", new Blob([JSON.stringify(blank)]), "map.wam");
        const response = await fetch(url, { method: "PUT", headers: { "If-None-Match": "*" }, body });
        expect(response.status).toBe(412);
        expect(await disk.readFileAsString(key)).toBe("edited");
    });

    it("lets one creator win, rejects unsupported conditions and still permits normal PUT", async () => {
        const names = ["./one.tmj", "./two.tmj"];
        const statuses = await Promise.all(names.map(async (name) => (await put(name)).status));
        expect([...statuses].sort()).toEqual([200, 412]);
        expect((await put("./bad.tmj", { "If-None-Match": '"etag"' })).status).toBe(400);
        expect(await disk.readFileAsString(key)).toBe(
            JSON.stringify({ ...blank, mapUrl: names[statuses.indexOf(200)] })
        );
        expect((await put("./replace.tmj", {})).status).toBe(200);
        expect(await disk.readFileAsString(key)).toBe(JSON.stringify({ ...blank, mapUrl: "./replace.tmj" }));
    });

    it("has one winner on disk even without the HTTP process lock", async () => {
        const contents = ["first", "second", "third", "fourth"];
        const results = await Promise.all(contents.map((body) => disk.writeStringAsFileIfAbsent(key, body)));
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await disk.readFileAsString(key)).toBe(contents[results.indexOf(true)]);
        expect(await readdir(path.join(directory, "rooms/a"))).toEqual(["map.wam"]);
    });

    it("leaves no partial file when the disk cannot publish a complete one", async () => {
        const link = vi.spyOn(fs, "link").mockRejectedValueOnce(new Error("link unsupported"));
        try {
            await expect(disk.writeStringAsFileIfAbsent(key, "new")).rejects.toThrow("link unsupported");
            expect(await readdir(path.join(directory, "rooms/a"))).toEqual([]);
        } finally {
            link.mockRestore();
        }
    });
});

describe("S3 conditional write", () => {
    it.each([
        { head: 200, put: 200, created: false },
        { head: 404, put: 200, created: true },
        { head: 404, put: 412, created: false },
        { head: 503, put: 200, created: undefined },
        { head: 404, put: 503, created: undefined },
    ])("HEAD $head, PUT $put", async ({ head, put, created }) => {
        // The real SDK against a disposable HTTP endpoint. Check the condition reaches the wire.
        const app = express();
        const condition = vi.fn();
        app.head(`/bucket/${key}`, (_req, res) => res.status(head).end());
        app.put(`/bucket/${key}`, (req, res) => {
            condition(req.header("If-None-Match"));
            res.status(put).end();
        });
        const s3 = new S3({
            endpoint: await listen(app),
            region: "us-east-1",
            credentials: { accessKeyId: "test", secretAccessKey: "test" },
            forcePathStyle: true,
            maxAttempts: 1,
        });
        try {
            const create = new S3FileSystem(s3, "bucket").writeStringAsFileIfAbsent(key, "{}");
            if (created === undefined) await expect(create).rejects.toThrow();
            else await expect(create).resolves.toBe(created);
            if (head === 404) expect(condition).toHaveBeenCalledWith("*");
            else expect(condition).not.toHaveBeenCalled();
        } finally {
            s3.destroy();
        }
    });
});
