import { createHmac } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { expect, it, vi } from "vitest";
import type { FileSystemInterface } from "../../Upload/FileSystemInterface";
import { serveWam } from "../FileFetcher";
import { isWamRetryFromBack } from "../WamRetryToken";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "true";
    process.env.PATH_PREFIX = "/map-storage";
    process.env.SECRET_KEY = "";
});

it("reads the file the editor loads first: the one under the forwarded host without its port", async () => {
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
        // Editor RPCs take the name from URL.hostname, without the port: the served file must be the same one.
        expect(editorCopy).toHaveBeenCalledWith("maps.example.test/a/map.wam");
        expect(serveStaticFile.mock.calls.map(([key]) => key)).toEqual(["maps.example.test/a/map.wam"]);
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

async function request(
    path: string,
    editorCopy: (key: string) => object | undefined,
    confirmWithStore?: (key: string) => Promise<void>,
    mayConfirm?: (value: unknown) => boolean
) {
    const app = express();
    const serveStaticFile = vi.fn((_key: string, res: express.Response) => {
        res.send({});
    });
    const fileSystem = { serveStaticFile } as unknown as FileSystemInterface;
    app.get(/.*\.wam$/, serveWam(fileSystem, editorCopy, confirmWithStore, mayConfirm));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    try {
        const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
        return { status: response.status, body: await response.text() };
    } finally {
        server.close();
        server.closeAllConnections();
    }
}

// The proxy has already removed the public prefix, so a universe of the same name must stay in the key.
it("does not remove the path prefix a second time from the editor's key", async () => {
    const editorCopy = vi.fn().mockReturnValue(undefined);
    await request("/map-storage/world/room/map.wam", editorCopy);
    expect(editorCopy).toHaveBeenCalledWith("127.0.0.1/map-storage/world/room/map.wam");
});

it("checks the copy in memory against the file before answering a recovery check", async () => {
    let copy = { mapUrl: "old.tmj" };
    const confirm = vi.fn(async () => {
        await Promise.resolve();
        copy = { mapUrl: "new.tmj" };
    });

    expect((await request("/a/map.wam", () => copy, confirm)).body).toContain("old.tmj");
    expect(confirm).not.toHaveBeenCalled();
    expect((await request("/a/map.wam?_wamRetry=1", () => copy, confirm)).body).toContain("new.tmj");
    expect(confirm).toHaveBeenCalledWith("127.0.0.1/a/map.wam");
});

it("starts no comparison for a request that did not come from back", async () => {
    const confirm = vi.fn(() => Promise.resolve());
    const signed = (value: unknown) => isWamRetryFromBack(value, "shared", 1_000);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const signature = createHmac("sha256", "shared").update("wam-confirm:2000.nonce").digest("base64url");

    const unsigned = ["1", "2000.nonce." + signature.replace(/.$/, "!"), "900.nonce." + signature];
    const answers = await Promise.all(
        unsigned.map((value) => request(`/a/map.wam?_wamRetry=${value}`, () => ({ mapUrl: "a.tmj" }), confirm, signed))
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(confirm).not.toHaveBeenCalled();
    await request(`/a/map.wam?_wamRetry=2000.nonce.${signature}`, () => ({ mapUrl: "a.tmj" }), confirm, signed);
    expect(confirm).toHaveBeenCalledOnce();
});

it("takes a signed value only until it expires, and any value where there is no shared secret", () => {
    const signature = createHmac("sha256", "shared").update("wam-confirm:2000.nonce").digest("base64url");
    expect(isWamRetryFromBack(`2000.nonce.${signature}`, "shared", 1_999)).toBe(true);
    expect(isWamRetryFromBack(`2000.nonce.${signature}`, "shared", 2_000)).toBe(false);
    expect(isWamRetryFromBack(`2000.nonce.${signature}`, "other", 1_000)).toBe(false);
    expect(isWamRetryFromBack(["a", "b"], "shared", 1_000)).toBe(false);
    expect(isWamRetryFromBack("1", "", 1_000)).toBe(true);
});

it("does not answer a recovery check with a copy it could not confirm", async () => {
    const response = await request(
        "/a/map.wam?_wamRetry=1",
        () => ({ mapUrl: "old.tmj" }),
        () => Promise.reject(new Error("store unavailable"))
    );
    expect(response.status).toBe(500);
    expect(response.body).not.toContain("old.tmj");
});

it("finds a room kept only under the forwarded host with its port, as an upload through a proxy keeps it", async () => {
    const app = express();
    app.set("trust proxy", true);
    const serveStaticFile = vi.fn((key: string, res: express.Response, next: express.NextFunction) => {
        if (key === "maps.example.test:8443/a/map.wam") return void res.send({});
        next();
    });
    app.get(
        /.*\.wam$/,
        serveWam({ serveStaticFile } as unknown as FileSystemInterface, () => undefined)
    );
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    try {
        const response = await fetch(`http://127.0.0.1:${address.port}/a/map.wam`, {
            headers: { "X-Forwarded-Host": "maps.example.test:8443" },
        });
        expect(response.status).toBe(200);
        expect(serveStaticFile.mock.calls.map(([key]) => key)).toEqual([
            "maps.example.test/a/map.wam",
            "maps.example.test:8443/a/map.wam",
        ]);
    } finally {
        server.close();
        server.closeAllConnections();
    }
});

it.each([
    ["nothing is listed under it", true, 200],
    ["it cannot be told whether the file is there", false, 403],
])("when the first name is refused and %s", async (_case, unlisted, status) => {
    const app = express();
    app.set("trust proxy", true);
    const serveStaticFile = vi.fn((key: string, res: express.Response, next: express.NextFunction) => {
        if (key === "maps.example.test:8443/a/map.wam") return void res.send({});
        next(Object.assign(new Error("Forbidden"), { status: 403, unlisted }));
    });
    app.get(
        /.*\.wam$/,
        serveWam({ serveStaticFile } as unknown as FileSystemInterface, () => undefined)
    );
    app.use((error: { status: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(error.status).end();
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    try {
        const response = await fetch(`http://127.0.0.1:${address.port}/a/map.wam`, {
            headers: { "X-Forwarded-Host": "maps.example.test:8443" },
        });
        expect(response.status).toBe(status);
    } finally {
        server.close();
        server.closeAllConnections();
    }
});
