import { once } from "node:events";
import express from "express";
import { expect, it, vi } from "vitest";
import type { FileSystemInterface } from "../../Upload/FileSystemInterface";
import { serveWam } from "../FileFetcher";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "true";
});

it("reads the file under the forwarded host, as uploads do, and the editor copy under the editor's key", async () => {
    const app = express();
    app.set("trust proxy", true);
    const editorCopy = vi.fn().mockReturnValue(undefined);
    const serveStaticFile = vi.fn((_key: string, res: express.Response) => {
        res.send({});
    });
    app.get(/.*\.wam$/, serveWam({ serveStaticFile } as unknown as FileSystemInterface, editorCopy));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    try {
        await fetch(`http://127.0.0.1:${address.port}/a/map.wam`, {
            headers: { "X-Forwarded-Host": "maps.example.test:8443" },
        });
        // Editor RPCs take the name from URL.hostname, without the port. The file keeps the forwarded host.
        expect(editorCopy).toHaveBeenCalledWith("maps.example.test/a/map.wam");
        expect(serveStaticFile.mock.calls[0][0]).toBe("maps.example.test:8443/a/map.wam");
    } finally {
        server.close();
    }
});

it("serves the room when two proxies each added a forwarded host", async () => {
    const app = express();
    app.set("trust proxy", true);
    const editorCopy = vi.fn().mockReturnValue(undefined);
    const serveStaticFile = vi.fn((_key: string, res: express.Response) => {
        res.send({});
    });
    app.get(/.*\.wam$/, serveWam({ serveStaticFile } as unknown as FileSystemInterface, editorCopy));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    try {
        const response = await fetch(`http://127.0.0.1:${address.port}/a/map.wam`, {
            headers: { "X-Forwarded-Host": "Maps.example.test:8443, proxy.internal" },
        });
        expect(response.status).toBe(200);
        expect(editorCopy).toHaveBeenCalledWith("maps.example.test/a/map.wam");
    } finally {
        server.close();
    }
});
