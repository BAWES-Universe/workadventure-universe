import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { WAMVersionHash } from "@workadventure/map-editor/src/WAMVersionHash";
import { expect, it } from "vitest";

/** Runs a map-storage with unsaved edits against a local S3 endpoint and ends it with SIGTERM. */
async function terminate(honoursIfMatch: boolean) {
    // A local S3 endpoint. Use a real S3FileSystem and AWS client without any remote bucket.
    const bucket = new Map<string, string>();
    const conditions: (string | undefined)[] = [];
    let refused = false;
    let releaseCache!: () => void;
    const lastMapSaved = new Promise<void>((resolve) => {
        releaseCache = resolve;
    });
    let probe = false;
    const server = createServer((req, res) => {
        const key = req.url?.split("?")[0];
        if (!key) {
            res.writeHead(400).end();
            return;
        }
        // The scratch key of the bucket check.
        if (key.includes(".conditional-write-probe-")) {
            req.resume();
            const ifMatch = req.headers["if-match"];
            if (req.method === "DELETE") {
                probe = false;
                res.writeHead(204).end();
            } else if (req.method === "PUT") {
                if (probe && req.headers["if-none-match"]) return void res.writeHead(412).end();
                if (honoursIfMatch && ifMatch && ifMatch !== '"probe"') return void res.writeHead(412).end();
                probe = true;
                res.writeHead(200, { ETag: '"probe"' }).end();
            } else {
                res.writeHead(probe ? 200 : 404, { ETag: '"probe"' }).end(req.method === "HEAD" ? "" : "{}");
            }
            return;
        }
        // Only a recovery copy is looked for before it is written.
        if (req.method === "HEAD") {
            res.writeHead(bucket.has(key) ? 200 : 404).end();
            return;
        }
        if (req.method === "GET" && key === "/maps/__cache.json") {
            // The metadata refresh starts during drain and is still pending after both maps are safe.
            // No map file is saved by a store that cannot check an update.
            if (!honoursIfMatch) releaseCache();
            void lastMapSaved.then(() => {
                setTimeout(() => res.end(JSON.stringify({ version: WAMVersionHash, maps: {} })), 100);
            });
            return;
        }
        if (req.method === "GET" && key.endsWith(".bak")) {
            res.end(bucket.get(key));
            return;
        }
        if (req.method === "GET") {
            res.setHeader("ETag", '"original"');
            res.end(
                JSON.stringify({ version: "2.0.0", mapUrl: "map.tmj", entities: {}, areas: [], entityCollections: [] })
            );
            return;
        }
        if (req.method !== "PUT") {
            res.writeHead(405).end();
            return;
        }
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk: string) => {
            body += chunk;
        });
        req.on("end", () => {
            if (key.endsWith(".wam")) conditions.push(req.headers["if-match"]);
            if (key.endsWith("/first.wam") && !refused) {
                refused = true;
                res.writeHead(503).end();
                return;
            }
            bucket.set(key, body);
            res.setHeader("ETag", '"saved"');
            res.end();
            if (bucket.has("/maps/first.wam") && bucket.has("/maps/second.wam")) releaseCache();
        });
    });
    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
    });
    try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing S3 test port");
        await promisify(execFile)(process.execPath, ["--import", "tsx", "src/tests/terminateMapStorage.ts"], {
            timeout: 20_000,
            killSignal: "SIGKILL",
            env: {
                API_URL: "localhost:50051",
                PUSHER_URL: "http://localhost",
                MAP_STORAGE_API_TOKEN: "test",
                AWS_ACCESS_KEY_ID: "test",
                AWS_SECRET_ACCESS_KEY: "test",
                AWS_DEFAULT_REGION: "us-east-1",
                AWS_BUCKET: "maps",
                AWS_URL: `http://127.0.0.1:${address.port}`,
                AWS_MAX_ATTEMPTS: "1",
                TSX_TSCONFIG_PATH: "tsconfig-node.json",
            },
        });
    } finally {
        server.close();
    }
    return { bucket, conditions, refused };
}

it("SIGTERM persists all outstanding edits through the S3 client, including a retry and a late edit", async () => {
    const { bucket, conditions, refused } = await terminate(true);
    expect(refused).toBe(true);
    expect(conditions).toEqual(['"original"', '"original"', '"original"']);
    expect(JSON.parse(bucket.get("/maps/__cache.json") ?? "{}")).toMatchObject({
        maps: { "second.wam": { mapUrl: "map.tmj" } },
    });
    for (const key of ["/maps/first.wam", "/maps/second.wam"]) {
        expect(JSON.parse(bucket.get(key) ?? "{}")).toMatchObject({ entities: { chair: { x: 10, y: 20 } } });
    }
}, 25_000);

it("SIGTERM keeps unsaved edits beside a room file that the store cannot safely update", async () => {
    const { bucket, conditions } = await terminate(false);
    expect(conditions).toEqual([]);
    for (const key of ["/maps/first.wam", "/maps/second.wam"]) {
        const copy = [...bucket.keys()].find((name) => name.startsWith(key + ".unsaved-"));
        expect(JSON.parse(bucket.get(copy ?? "") ?? "{}")).toMatchObject({ entities: { chair: { x: 10, y: 20 } } });
    }
}, 25_000);
