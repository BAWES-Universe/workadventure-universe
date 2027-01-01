import { once } from "node:events";
import type { Server } from "node:http";
import { S3, S3ServiceException } from "@aws-sdk/client-s3";
import express, { type Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileSystem } from "../../fileSystem";
import { mapsManager } from "../../MapsManager";
import { FileNotFoundError } from "../FileNotFoundError";
import type { FileSystemInterface, FileVersion } from "../FileSystemInterface";
import { S3FileSystem } from "../S3FileSystem";
import { UnsafeUpdateError } from "../UnsafeUpdateError";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
});

type Flaw =
    | "none"
    | "ignores conditions"
    | "rejects If-Match"
    | "rejects If-None-Match"
    | "no ETag"
    | "403 if missing"
    | "matches bare ETags"
    | "ignores bare ETags";

let server: Server;
let s3: S3;
const puts: { key: string; ifMatch?: string; ifNoneMatch?: string }[] = [];
const objects = new Map<string, string>();

async function bucket(flaw: Flaw) {
    const app = express();
    app.use((req, res) => {
        const key = req.path.replace("/bucket/", "");
        req.resume();
        req.on("end", () => {
            if (req.method === "PUT") {
                const ifMatch = req.header("If-Match");
                const ifNoneMatch = req.header("If-None-Match");
                puts.push({ key, ifMatch, ifNoneMatch });
                if (flaw === "rejects If-Match" && ifMatch) return void res.status(501).end();
                if (flaw === "rejects If-None-Match" && ifNoneMatch) return void res.status(501).end();
                if (flaw !== "ignores conditions") {
                    if (ifNoneMatch && objects.has(key)) return void res.status(412).end();
                    // Ceph compares If-Match with the ETag as stored, which has no quotes.
                    const bare = flaw === "matches bare ETags" || flaw === "ignores bare ETags";
                    const current = bare ? objects.get(key)?.replace(/"/g, "") : objects.get(key);
                    const ignored = flaw === "ignores bare ETags" && !ifMatch?.startsWith('"');
                    if (ifMatch && !ignored && ifMatch !== current) return void res.status(412).end();
                }
                objects.set(key, '"current"');
                if (flaw !== "no ETag") res.set("ETag", '"current"');
                return void res.status(200).end();
            }
            if (req.method === "DELETE") {
                objects.delete(key);
                return void res.status(204).end();
            }
            if (req.query["list-type"]) {
                const prefix = typeof req.query.prefix === "string" ? req.query.prefix : "";
                const found = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort();
                const contents = found.map((name) => `<Contents><Key>${name}</Key></Contents>`).join("");
                return void res
                    .type("application/xml")
                    .send(
                        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${contents}</ListBucketResult>`
                    );
            }
            if (!objects.has(key)) {
                if (flaw === "403 if missing") return void res.status(403).end();
                return void res.status(404).type("application/xml").send("<Error><Code>NoSuchKey</Code></Error>");
            }
            // Express would add its own ETag.
            res.writeHead(200, flaw === "no ETag" ? {} : { ETag: '"current"' }).end(req.method === "HEAD" ? "" : "{}");
        });
    });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    s3 = new S3({
        endpoint: `http://127.0.0.1:${address.port}`,
        region: "us-east-1",
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
        forcePathStyle: true,
        maxAttempts: 1,
    });
    return new S3FileSystem(s3, "bucket");
}

describe("the startup bucket check", () => {
    beforeEach(() => {
        puts.length = 0;
        objects.clear();
        vi.spyOn(console, "info").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => {
        s3.destroy();
        server.close();
        server.closeAllConnections();
        vi.restoreAllMocks();
    });

    async function update(files: S3FileSystem) {
        const version: FileVersion = {};
        objects.set("map.wam", '"current"');
        await files.readFileAsString("map.wam", version);
        await files.writeStringAsFile("map.wam", "{}", version);
        return puts[puts.length - 1];
    }

    it("keeps both conditions on a bucket that honours them, and removes its scratch key", async () => {
        const files = await bucket("none");
        await files.checkBucket();
        expect(objects.size).toBe(0);
        expect(console.error).not.toHaveBeenCalled();
        expect(await update(files)).toMatchObject({ ifMatch: '"current"' });
        await files.writeStringAsFileIfAbsent("new.wam", "{}");
        expect(puts[puts.length - 1].ifNoneMatch).toBe("*");
        // A map list that was not there when looked for is not written over one made since.
        await files.writeStringAsFile("__cache.json", "{}", { absent: true });
        expect(puts[puts.length - 1].ifNoneMatch).toBe("*");
        await expect(files.writeStringAsFile("__cache.json", "{}", { absent: true })).rejects.toThrow();
    });

    it("sends the ETag without quotes to a store that refuses it with them, and still refuses a stale write", async () => {
        const files = await bucket("matches bare ETags");
        await files.checkBucket();
        expect(objects.size).toBe(0);
        expect(console.error).not.toHaveBeenCalled();
        expect(await update(files)).toMatchObject({ key: "map.wam", ifMatch: "current" });
        // Twice in a row: the version kept after a write goes out the same way.
        const version: FileVersion = {};
        await files.readFileAsString("map.wam", version);
        await files.writeStringAsFile("map.wam", "{}", version);
        await files.writeStringAsFile("map.wam", "{}", version);
        expect(puts[puts.length - 1].ifMatch).toBe("current");
        await expect(files.writeStringAsFile("map.wam", "{}", { etag: '"old"' })).rejects.toThrow();
    });

    it.each(["rejects If-Match", "no ETag", "ignores conditions", "ignores bare ETags"] as const)(
        "updates no room file, and reports it, when the bucket %s, where an older map could replace a newer one",
        async (flaw) => {
            const files = await bucket(flaw);
            await files.checkBucket();
            await expect(update(files)).rejects.toBeInstanceOf(UnsafeUpdateError);
            expect(puts.filter((put) => put.key === "map.wam")).toHaveLength(0);
            expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/Room files cannot be .*updated/));
            // The map list is rebuilt from the files, so it goes on being saved.
            objects.set("__cache.json", '"current"');
            const version: FileVersion = {};
            await files.readFileAsString("__cache.json", version);
            await files.writeStringAsFile("__cache.json", "{}", version);
            expect(puts[puts.length - 1].key).toBe("__cache.json");
        }
    );

    it.each(["rejects If-None-Match", "ignores conditions"] as const)(
        "creates no new map file on a bucket that %s, where a late create could replace a furnished room",
        async (flaw) => {
            const files = await bucket(flaw);
            await files.checkBucket();
            await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).rejects.toThrow("does not honour");
            expect(puts.filter((put) => put.key === "new.wam")).toHaveLength(0);
            expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Room files cannot be created"));
            // An existing file is still answered as existing, and a copy named by its content is still kept.
            objects.set("map.wam", '"current"');
            await expect(files.writeStringAsFileIfAbsent("map.wam", "{}")).resolves.toBe(false);
            await expect(files.writeStringAsFileIfAbsent(`map.wam.unsaved-${"0".repeat(64)}.bak`, "{}")).resolves.toBe(
                true
            );
        }
    );

    // One 501 from something in the way, and then the check fails on a later step.
    function failOnce(files: S3FileSystem) {
        let step = 0;
        s3.middlewareStack.add(
            (next) => (args) => {
                const input = args.input as { Key?: string; IfNoneMatch?: string; Body?: unknown };
                if (!input.Key?.startsWith(".conditional-write-probe-") || step > 1) return next(args);
                if (step === 0 && input.IfNoneMatch) {
                    step = 1;
                    return Promise.reject(
                        new S3ServiceException({
                            name: "NotImplemented",
                            $fault: "server",
                            $metadata: { httpStatusCode: 501 },
                        })
                    );
                }
                if (step === 1 && !input.Body) {
                    step = 2;
                    return Promise.reject(new Error("unreachable"));
                }
                return next(args);
            },
            { step: "initialize", name: "failOnce" }
        );
        return files.checkBucket();
    }

    it("lets a check that failed part way change nothing", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const files = await bucket("none");
        await files.checkBucket();
        await failOnce(files);
        await files.writeStringAsFileIfAbsent("new.wam", "{}");
        expect(puts[puts.length - 1]).toMatchObject({ key: "new.wam", ifNoneMatch: "*" });
    });

    it("is not left refusing creates by a check that failed part way", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const files = await bucket("none");
        await failOnce(files);
        await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).resolves.toBe(true);
    });

    it("checks a refusing bucket again, so fixing it needs no restart", async () => {
        const files = await bucket("none");
        let ignoring = true;
        s3.middlewareStack.add(
            (next) => (args) => {
                if (ignoring) delete (args.input as { IfNoneMatch?: string }).IfNoneMatch;
                return next(args);
            },
            { step: "initialize" }
        );
        await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).rejects.toThrow("does not honour");
        ignoring = false;
        await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).resolves.toBe(true);
    });

    it("goes on saving an open map after a recheck finds the bucket fixed", async () => {
        const files = await bucket("none");
        let broken = true;
        s3.middlewareStack.add(
            (next) => (args) => {
                const input = args.input as { IfMatch?: string; IfNoneMatch?: string };
                if (broken && (input.IfMatch || input.IfNoneMatch)) {
                    return Promise.reject(
                        new S3ServiceException({
                            name: "NotImplemented",
                            $fault: "server",
                            $metadata: { httpStatusCode: 501 },
                        })
                    );
                }
                return next(args);
            },
            { step: "initialize" }
        );
        await files.checkBucket();
        objects.set("map.wam", '"current"');
        const version: FileVersion = {};
        await files.readFileAsString("map.wam", version);
        await expect(files.writeStringAsFile("map.wam", "{}", version)).rejects.toThrow("does not honour If-Match");
        broken = false;
        // The save looks at the bucket again itself, and names the version read while it was broken.
        await files.writeStringAsFile("map.wam", "{}", version);
        expect(puts[puts.length - 1]).toMatchObject({ key: "map.wam", ifMatch: '"current"' });
    });

    it("checks the bucket before a create that arrives first", async () => {
        const files = await bucket("none");
        await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).resolves.toBe(true);
        expect(puts.some((put) => put.key.startsWith(".conditional-write-probe-"))).toBe(true);
        expect(puts[puts.length - 1]).toMatchObject({ key: "new.wam", ifNoneMatch: "*" });
    });

    it("creates nothing while the bucket cannot be checked, and creates once it can", async () => {
        const files = await bucket("none");
        let failing = true;
        s3.middlewareStack.add(
            (next) => (args) =>
                failing && "Body" in (args.input as object) ? Promise.reject(new Error("unreachable")) : next(args),
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).rejects.toThrow("not been checked");
        expect(objects.has("new.wam")).toBe(false);
        failing = false;
        await expect(files.writeStringAsFileIfAbsent("new.wam", "{}")).resolves.toBe(true);
    });

    it("reports a bucket that ignores conditions", async () => {
        const files = await bucket("ignores conditions");
        await files.checkBucket();
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("ignores If-None-Match, ignores If-Match"));
    });

    it("does not take 403 for missing after a check that failed on credentials", async () => {
        const files = await bucket("none");
        // Credentials fail during the check: every request answers 403.
        let failing = true;
        s3.middlewareStack.add(
            (next) => (args) =>
                failing
                    ? Promise.reject(
                          new S3ServiceException({
                              name: "Forbidden",
                              $fault: "client",
                              $metadata: { httpStatusCode: 403 },
                          })
                      )
                    : next(args),
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await files.checkBucket();
        await expect(files.isFile("absent.wam")).rejects.toMatchObject({ name: "Forbidden" });
        failing = false;
    });

    it("does not take 403 for missing once credentials are revoked after the check", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        objects.set("map.wam", '"current"');
        s3.middlewareStack.add(
            () => () =>
                Promise.reject(
                    new S3ServiceException({
                        name: "Forbidden",
                        $fault: "client",
                        $metadata: { httpStatusCode: 403 },
                    })
                ),
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(files.isFile("map.wam")).rejects.toMatchObject({ name: "Forbidden" });
        await expect(files.readFileAsString("map.wam")).rejects.toMatchObject({ name: "Forbidden" });
    });

    it.each(["confirmation", "refresh"])(
        "writes nothing to the bucket when a resident map's %s is refused",
        async (check) => {
            const files = await bucket("403 if missing");
            await files.checkBucket();
            const blank = { version: "2.0.0", mapUrl: "./map.tmj", areas: [], entities: {}, entityCollections: [] };
            vi.spyOn(fileSystem as FileSystemInterface, "readFileAsString")
                .mockImplementation(files.readFileAsString.bind(files))
                .mockImplementationOnce((_key, version) => {
                    if (version) version.etag = '"current"';
                    return Promise.resolve(JSON.stringify(blank));
                });
            vi.spyOn(console, "info").mockImplementation(() => undefined);
            await mapsManager.getOrLoadGameMap("gone.wam");
            const before = puts.length;
            try {
                if (check === "confirmation") {
                    await expect(mapsManager.confirmWithStore("gone.wam")).rejects.toMatchObject({
                        $metadata: { httpStatusCode: 403 },
                    });
                } else {
                    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
                    mapsManager.refreshFromStore("gone.wam");
                    await vi.waitFor(() =>
                        expect(console.error).toHaveBeenCalledWith(
                            "Could not check gone.wam for changes",
                            expect.anything()
                        )
                    );
                }
                expect(puts).toHaveLength(before);
            } finally {
                mapsManager.clearAfterUpload("gone.wam");
            }
        }
    );

    it("keeps a listed recovery copy on a bucket that rejects conditions and hides it from HEAD", async () => {
        const files = await bucket("rejects If-None-Match");
        await files.checkBucket();
        const copy = `rooms/a/map.wam.unsaved-${"0".repeat(64)}.bak`;
        objects.set(copy, '"current"');
        s3.middlewareStack.add(
            (next) => (args) => {
                const input = args.input as { Key?: string };
                if (input.Key !== copy) return next(args);
                return Promise.reject(
                    new S3ServiceException({ name: "NotFound", $fault: "client", $metadata: { httpStatusCode: 404 } })
                );
            },
            { step: "initialize" }
        );
        await expect(files.writeStringAsFileIfAbsent(copy, "{}")).resolves.toBe(false);
        expect(puts.filter((put) => put.key === copy)).toHaveLength(0);
    });

    it("works with credentials that may only write inside the map folders", async () => {
        const files = await bucket("403 if missing");
        s3.middlewareStack.add(
            (next) => (args) => {
                const input = args.input as { Key?: string; Body?: unknown };
                if (input.Body === undefined || input.Key?.startsWith("rooms/")) return next(args);
                return Promise.reject(
                    new S3ServiceException({ name: "Forbidden", $fault: "client", $metadata: { httpStatusCode: 403 } })
                );
            },
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(files.writeStringAsFileIfAbsent("rooms/a/map.wam", "{}")).resolves.toBe(true);
        await expect(files.isFile("rooms/a/absent.wam")).resolves.toBe(false);
        expect([...objects.keys()]).toEqual(["rooms/a/map.wam"]);
    });

    const forbidden = () =>
        new S3ServiceException({ name: "Forbidden", $fault: "client", $metadata: { httpStatusCode: 403 } });

    // One object is refused, while its folder can still be written, read and listed.
    function refuseReading(key: string) {
        s3.middlewareStack.add(
            (next) => (args) => {
                const input = args.input as { Key?: string; Body?: unknown };
                return input.Key === key && input.Body === undefined ? Promise.reject(forbidden()) : next(args);
            },
            { step: "initialize" }
        );
    }

    it("does not take one refused file for a missing one", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        objects.set("rooms/a/map.wam", '"current"');
        refuseReading("rooms/a/map.wam");
        objects.set("rooms/a/map.tmj", '"current"');

        await expect(files.isFile("rooms/a/map.wam")).rejects.toMatchObject({ name: "Forbidden" });
        await expect(files.readFileAsString("rooms/a/map.wam")).rejects.toMatchObject({ name: "Forbidden" });
        // Also once a missing neighbour has proved access to the folder.
        await expect(served(files, "rooms/a/absent.wam")).resolves.toEqual([]);
        expect((await served(files, "rooms/a/map.wam"))[0]).toMatchObject({ name: "Forbidden" });
    });

    it("does not take a refusal for a missing file where the bucket cannot be listed", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        s3.middlewareStack.add(
            (next) => (args) => "Prefix" in (args.input as object) ? Promise.reject(forbidden()) : next(args),
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);

        await expect(files.isFile("rooms/a/absent.wam")).rejects.toMatchObject({
            $metadata: { httpStatusCode: 403 },
        });
    });

    it("checks the folder it may write in again, once a bucket that refused creates there is fixed", async () => {
        const files = await bucket("none");
        let ignoring = true;
        s3.middlewareStack.add(
            (next) => (args) => {
                const input = args.input as { Key?: string; Body?: unknown; IfNoneMatch?: string };
                if (input.Body !== undefined && !input.Key?.startsWith("rooms/")) return Promise.reject(forbidden());
                if (ignoring) delete input.IfNoneMatch;
                return next(args);
            },
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(files.writeStringAsFileIfAbsent("rooms/a/map.wam", "{}")).rejects.toThrow("does not honour");

        ignoring = false;

        await expect(files.writeStringAsFileIfAbsent("rooms/a/map.wam", "{}")).resolves.toBe(true);
    });

    async function served(files: S3FileSystem, key: string, set = vi.fn()) {
        const next = vi.fn();
        files.serveStaticFile(key, { set } as unknown as Response, next);
        await vi.waitFor(() => expect(next).toHaveBeenCalled());
        return next.mock.calls[0] as unknown[];
    }

    it.each(["none", "403 if missing"] as const)("serves an absent room file as not found (%s)", async (flaw) => {
        const files = await bucket(flaw);
        await files.checkBucket();
        objects.set("rooms/a/map.tmj", '"current"');
        await expect(served(files, "rooms/a/map.wam")).resolves.toEqual([]);
    });

    it.each([
        ["NoSuchBucket", 404],
        ["AccessDenied", 403],
    ])("does not serve %s as an absent room file", async (name, httpStatusCode) => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        s3.middlewareStack.add(
            () => () =>
                Promise.reject(new S3ServiceException({ name, $fault: "client", $metadata: { httpStatusCode } })),
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const error = (await served(files, "rooms/a/map.wam"))[0];
        expect(error).toMatchObject({ name });
    });

    it("does not serve a 404 that does not come from the store's key lookup as an absent room file", async () => {
        const files = await bucket("none");
        await files.checkBucket();
        s3.middlewareStack.add(
            () => () =>
                Promise.reject(
                    new S3ServiceException({ name: "NotFound", $fault: "client", $metadata: { httpStatusCode: 404 } })
                ),
            { step: "initialize" }
        );
        const error = (await served(files, "rooms/a/map.wam"))[0];
        expect(error).toMatchObject({ name: "NotFound" });
    });

    it("writes nothing to prove a file missing from a folder with a file it can read", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        objects.set("rooms/a/map.tmj", '"current"');
        const before = puts.length;
        await expect(served(files, "rooms/a/map.wam")).resolves.toEqual([]);
        expect(puts).toHaveLength(before);
    });

    it("never writes for a request anyone can send: in an empty folder the refusal stands", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const before = puts.length;
        const [refusal] = await served(files, "rooms/a/map.wam");
        expect(refusal).toMatchObject({ $metadata: { httpStatusCode: 403 }, unlisted: true });
        expect(puts).toHaveLength(before);
    });

    it("does not check the bucket for a request anyone can send", async () => {
        const files = await bucket("403 if missing");
        objects.set("rooms/a/map.tmj", '"current"');
        await expect(served(files, "rooms/a/map.wam")).resolves.toEqual([]);
        expect(puts).toHaveLength(0);
    });

    it.each([
        ["403 if missing", [["X-Absence-Inferred", "1"]]],
        ["none", []],
    ] as const)("says when an absence is only inferred from a refusal (%s)", async (flaw, headers) => {
        const files = await bucket(flaw);
        await files.checkBucket();
        const set = vi.fn();
        objects.set("rooms/a/map.tmj", '"current"');
        await served(files, "rooms/a/map.wam", set);
        // The proof is reused for the second answer, which says the same.
        await served(files, "rooms/a/map.wam", set);
        expect(set.mock.calls).toEqual([...headers, ...headers]);
    });

    it("does not let the access proof of one folder answer for another", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        objects.set("rooms/a/map.tmj", '"current"');
        await expect(served(files, "rooms/a/map.wam")).resolves.toEqual([]);
        // These credentials are refused in the second folder, for reading and for writing.
        s3.middlewareStack.add(
            (next) => (args) => {
                if (!(args.input as { Key?: string }).Key?.startsWith("rooms/b/")) return next(args);
                return Promise.reject(
                    new S3ServiceException({ name: "Forbidden", $fault: "client", $metadata: { httpStatusCode: 403 } })
                );
            },
            { step: "initialize" }
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const error = (await served(files, "rooms/b/map.wam"))[0];
        expect(error).toMatchObject({ name: "Forbidden" });
    });

    it("takes a 404 as proof that a file is missing", async () => {
        const files = await bucket("none");
        await files.checkBucket();
        const inferred = vi.fn();
        await expect(files.isFile("absent.wam", inferred)).resolves.toBe(false);
        expect(inferred).not.toHaveBeenCalled();
    });

    it("reads 403 as missing when that is how the bucket answers for a missing key", async () => {
        const files = await bucket("403 if missing");
        await files.checkBucket();
        const inferred = vi.fn();
        await expect(files.isFile("absent.wam", inferred)).resolves.toBe(false);
        // A refusal is all the store said, so the caller is told the absence is not proven.
        expect(inferred).toHaveBeenCalledOnce();
        await expect(files.readFileAsString("absent.wam")).rejects.toBeInstanceOf(FileNotFoundError);
        await expect(files.writeStringAsFileIfAbsent("absent.wam", "{}")).resolves.toBe(true);
        // The keys written to tell a missing file from a refused one are removed again.
        expect([...objects.keys()]).toEqual(["absent.wam"]);
    });
});
