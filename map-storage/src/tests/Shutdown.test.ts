import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("SIGTERM persists all outstanding edits through the S3 client, including a retry and a late edit", async () => {
    // A local S3 endpoint. Use a real S3FileSystem and AWS client without any remote bucket.
    const bucket = new Map<string, string>();
    let refused = false;
    const server = createServer((req, res) => {
        const key = req.url?.split("?")[0];
        if (!key) {
            res.writeHead(400).end();
            return;
        }
        if (req.method === "GET") {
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
            if (key.endsWith("/first.wam") && !refused) {
                refused = true;
                res.writeHead(503).end();
                return;
            }
            bucket.set(key, body);
            res.end();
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
        expect(refused).toBe(true);
        for (const key of ["/maps/first.wam", "/maps/second.wam"]) {
            expect(JSON.parse(bucket.get(key) ?? "{}")).toMatchObject({ entities: { chair: { x: 10, y: 20 } } });
        }
    } finally {
        server.close();
    }
}, 25_000);
