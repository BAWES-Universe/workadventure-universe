import os from "node:os";
import path from "node:path";
import * as fsExtra from "fs-extra";
import fsExtraDefault from "fs-extra";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { S3 } from "@aws-sdk/client-s3";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
});

// The module that builds the real, global file system imports the classes under test (a circular import): not needed here.
vi.mock("../../fileSystem", () => ({ fileSystem: {} }));

import { DiskFileSystem } from "../DiskFileSystem";
import { S3FileSystem } from "../S3FileSystem";

describe("DiskFileSystem create-only write", () => {
    let dir: string;
    let disk: DiskFileSystem;
    beforeEach(async () => {
        dir = await fsExtra.mkdtemp(path.join(os.tmpdir(), "map-storage-test-"));
        disk = new DiskFileSystem(dir);
    });
    afterEach(async () => {
        await fsExtra.remove(dir);
    });

    it("creates a new file once and refuses to replace it", async () => {
        expect(await disk.writeStringAsFileIfAbsent("a/b.txt", "first")).toBe(true);
        expect(await disk.writeStringAsFileIfAbsent("a/b.txt", "second")).toBe(false);
        expect(await disk.readFileAsString("a/b.txt")).toBe("first");
    });

    it("lets exactly one of several simultaneous creators win, decided by the file system", async () => {
        const results = await Promise.all(
            ["one", "two", "three", "four"].map((v) => disk.writeStringAsFileIfAbsent("race/file.txt", v))
        );
        expect(results.filter(Boolean)).toHaveLength(1);
    });

    it("a create that fails half-way leaves no file behind, so the next create-only write is not refused by a broken file", async () => {
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            file: string,
            data: string,
            o: object
        ) => Promise<void>;
        // The disk fills up while the content is being written: part of it is on disk, then the write fails.
        const failing = vi.spyOn(fsExtraDefault, "writeFile").mockImplementationOnce((async (file: string) => {
            await realWrite(file, "par", { flag: "wx" });
            throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        }) as never);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "whole content")).rejects.toThrow("no space");
        failing.mockRestore();
        expect(await disk.fileExists("a/b.wam")).toBe(false);
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual([]); // no temporary file left either
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "whole content")).toBe(true);
        expect(await disk.readFileAsString("a/b.wam")).toBe("whole content");
    });

    it("a failure to remove the temporary file never turns a successful create into an error", async () => {
        const rm = vi
            .spyOn(fsExtraDefault, "rm")
            .mockImplementationOnce((() =>
                Promise.reject(Object.assign(new Error("permission denied"), { code: "EACCES" }))) as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "content")).toBe(true);
        expect(await disk.readFileAsString("a/b.wam")).toBe("content");
        rm.mockRestore();
        log.mockRestore();
    });

    it("on a disk that cannot hard-link it falls back to an exclusive create: still one winner, never an overwrite", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "first")).toBe(true);
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "second")).toBe(false);
        expect(await disk.readFileAsString("a/b.wam")).toBe("first");
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual(["b.wam"]); // no temporary file left
        link.mockRestore();
    });

    it("in the no-hard-link fallback, a write that fails half-way removes the partial file this request created", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            // The first write goes to the temporary file and works; the fallback's own write fails (full disk).
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async (target: string | number, _data: string, options?: object) => {
                await realWrite(target, "par", options); // part of the content reaches the disk ...
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); // ... then it fails
            }) as never);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "whole content")).rejects.toThrow("no space");
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.fileExists("a/b.wam")).toBe(false);
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "whole content")).toBe(true);
    });

    it("in the fallback, the cleanup never removes a different file that took the name in the meantime", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async () => {
                // Somebody replaces the half-written file with their own, then this write fails.
                await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
                await realWrite(path.join(dir, "a", "b.wam"), "theirs");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("theirs");
    });

    it("in the fallback, if giving somebody else's file back fails (full disk), their complete file is restored, not deleted (Opus on #2260)", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string | Buffer,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async () => {
                // Somebody replaces the half-written file with their own complete one, then this write fails.
                await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
                await realWrite(path.join(dir, "a", "b.wam"), "their complete file");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never)
            .mockImplementationOnce((async (target: string | number) => {
                // Giving their file back also hits the full disk: only part of it reaches the name.
                await realWrite(target, "their com");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never)
            .mockImplementation(realWrite as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        log.mockRestore();
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("their complete file");
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual(["b.wam"]); // nothing left aside
    });

    it("in the fallback, if reading somebody else's file back in fails (I/O error), their file is renamed back, not left under a hidden name (Opus L1 on #2260)", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string | Buffer,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async () => {
                // Somebody replaces the half-written file with their own complete one, then this write fails.
                await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
                await realWrite(path.join(dir, "a", "b.wam"), "their complete file");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never)
            .mockImplementation(realWrite as never);
        // The cleanup moved their file aside and now cannot read it.
        const reading = vi
            .spyOn(fsExtraDefault, "readFile")
            .mockImplementationOnce((() =>
                Promise.reject(Object.assign(new Error("input/output error"), { code: "EIO" }))) as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        log.mockRestore();
        reading.mockRestore();
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("their complete file");
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual(["b.wam"]); // nothing left under a hidden name
    });

    it("in the fallback, if this request's own file cannot be identified (fstat fails), nothing is moved and their file stays where it is (GPT read of #2260)", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string | Buffer,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async () => {
                // Somebody replaces the half-written file with their own complete one, then this write fails.
                await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
                await realWrite(path.join(dir, "a", "b.wam"), "their complete file");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never)
            .mockImplementation(realWrite as never);
        const looking = vi
            .spyOn(fsExtraDefault, "fstat")
            .mockImplementationOnce((() =>
                Promise.reject(Object.assign(new Error("input/output error"), { code: "EIO" }))) as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        log.mockRestore();
        looking.mockRestore();
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("their complete file");
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual(["b.wam"]);
    });

    it("in the fallback, if the moved-aside file cannot be looked at (stat fails), it is given back, not stranded under a hidden name (GPT read of #2260)", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string | Buffer,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async () => {
                // Somebody replaces the half-written file with their own complete one, then this write fails.
                await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
                await realWrite(path.join(dir, "a", "b.wam"), "their complete file");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never)
            .mockImplementation(realWrite as never);
        const looking = vi
            .spyOn(fsExtraDefault, "stat")
            .mockImplementationOnce((() =>
                Promise.reject(Object.assign(new Error("input/output error"), { code: "EIO" }))) as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        log.mockRestore();
        looking.mockRestore();
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("their complete file");
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual(["b.wam"]); // nothing left aside
    });

    it("in the fallback, if giving the file back fails and so does the look at the name, the log says where their file was left (Opus L1 on #2260)", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string | Buffer,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async () => {
                await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
                await realWrite(path.join(dir, "a", "b.wam"), "their complete file");
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
            }) as never)
            .mockImplementation(realWrite as never);
        // Giving their file back fails (the read), and then the look at the public name fails as well.
        const reading = vi
            .spyOn(fsExtraDefault, "readFile")
            .mockImplementationOnce((() =>
                Promise.reject(Object.assign(new Error("input/output error"), { code: "EIO" }))) as never);
        const realStat = fsExtraDefault.stat.bind(fsExtraDefault) as (target: string) => Promise<unknown>;
        const looking = vi
            .spyOn(fsExtraDefault, "stat")
            .mockImplementationOnce(realStat as never) // the look at the moved-aside file works
            .mockImplementationOnce((() =>
                Promise.reject(Object.assign(new Error("input/output error"), { code: "EIO" }))) as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        const lines = log.mock.calls.map((call) => String(call[0]));
        log.mockRestore();
        looking.mockRestore();
        reading.mockRestore();
        failing.mockRestore();
        link.mockRestore();
        const [hidden] = (await fsExtra.readdir(path.join(dir, "a"))).filter((name) => name !== "b.wam");
        expect(hidden).toBeDefined(); // their complete file is still under its hidden name ...
        expect(lines.some((line) => line.includes(hidden))).toBe(true); // ... and the log names it
    });

    it("in the fallback, a file that takes the name while the cleanup is running is never removed (CodeRabbit on #2260)", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realWrite = fsExtraDefault.writeFile.bind(fsExtraDefault) as (
            target: string | number,
            data: string,
            options?: object
        ) => Promise<void>;
        const failing = vi
            .spyOn(fsExtraDefault, "writeFile")
            .mockImplementationOnce(realWrite as never)
            .mockImplementationOnce((async (target: string | number, _data: string, options?: object) => {
                await realWrite(target, "par", options); // part of the content reaches the disk ...
                throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); // ... then it fails
            }) as never)
            .mockImplementation(realWrite as never);
        // The cleanup looks at the file once and then removes it. Right after that first look, somebody deletes the
        // partial file and writes a newer one under the same name: that one must survive.
        const realStat = fsExtraDefault.stat.bind(fsExtraDefault) as (target: string) => Promise<unknown>;
        const looking = vi.spyOn(fsExtraDefault, "stat").mockImplementationOnce((async (target: string) => {
            const answer = await realStat(target);
            await fsExtraDefault.remove(path.join(dir, "a", "b.wam"));
            await realWrite(path.join(dir, "a", "b.wam"), "newer");
            return answer;
        }) as never);
        await expect(disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).rejects.toThrow("no space");
        looking.mockRestore();
        failing.mockRestore();
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("newer");
        expect(await fsExtra.readdir(path.join(dir, "a"))).toEqual(["b.wam"]); // nothing left aside either
    });

    it("the temporary name does not depend on the file's name: a long valid name works (CodeRabbit on #2260)", async () => {
        const longName = `${"x".repeat(240)}.wam`; // 245 bytes: valid, but too long once a suffix is added to it
        expect(await disk.writeStringAsFileIfAbsent(`a/${longName}`, "content")).toBe(true);
        expect(await disk.readFileAsString(`a/${longName}`)).toBe("content");
    });

    it("listing skips temporary files and an entry that vanishes while listing, and keeps the rest (CodeRabbit on #2260)", async () => {
        await disk.writeStringAsFile("m/one.wam", "1");
        await disk.writeStringAsFile("m/gone.wam", "2");
        await disk.writeStringAsFile("m/two.wam", "3");
        await disk.writeStringAsFile("m/.0b9f3a52-4f5c-4a8e-9c1d-6a7f1e2b3c4d.tmp", "half");
        const realStat = fsExtraDefault.promises.stat.bind(fsExtraDefault.promises) as (
            target: string
        ) => Promise<unknown>;
        const vanishing = vi.spyOn(fsExtraDefault.promises, "stat").mockImplementation((async (target: string) => {
            if (target.endsWith("gone.wam")) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
            return realStat(target);
        }) as never);
        const listed = await disk.listFiles("m");
        vanishing.mockRestore();
        expect(listed.sort()).toEqual(["one.wam", "two.wam"]);
    });

    it("in the fallback, a failing close never replaces a successful create", async () => {
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        const realClose = fsExtraDefault.close.bind(fsExtraDefault) as (fd: number) => Promise<void>;
        const closing = vi.spyOn(fsExtraDefault, "close").mockImplementationOnce((async (fd: number) => {
            await realClose(fd); // do not leak the descriptor in the test
            throw Object.assign(new Error("input/output error"), { code: "EIO" });
        }) as never);
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "content")).toBe(true);
        expect(await disk.readFileAsString("a/b.wam")).toBe("content");
        closing.mockRestore();
        link.mockRestore();
        log.mockRestore();
    });

    it("in the fallback, a file that already exists is never deleted when the create answers 'exists'", async () => {
        await disk.writeStringAsFile("a/b.wam", "theirs");
        const link = vi
            .spyOn(fsExtraDefault, "link")
            .mockImplementation((() =>
                Promise.reject(Object.assign(new Error("operation not permitted"), { code: "EPERM" }))) as never);
        expect(await disk.writeStringAsFileIfAbsent("a/b.wam", "mine")).toBe(false);
        link.mockRestore();
        expect(await disk.readFileAsString("a/b.wam")).toBe("theirs");
    });

    it("fileExists is exact: a longer name or a directory with that name is not the file", async () => {
        await disk.writeStringAsFile("a/b.txt.bak", "x");
        await disk.writeStringAsFile("c/d.txt/inner.txt", "x");
        expect(await disk.fileExists("a/b.txt")).toBe(false);
        expect(await disk.fileExists("c/d.txt")).toBe(false);
        expect(await disk.fileExists("a/b.txt.bak")).toBe(true);
        // ... and a create-only write next to them still works
        expect(await disk.writeStringAsFileIfAbsent("a/b.txt", "new")).toBe(true);
    });
});

describe("S3FileSystem create-only write", () => {
    const notFound = Object.assign(new Error("NotFound"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
    const precondition = Object.assign(new Error("PreconditionFailed"), {
        name: "PreconditionFailed",
        $metadata: { httpStatusCode: 412 },
    });

    /** A bucket with these exact keys; HeadObject answers by exact key (as S3 does), PutObject records its input. */
    function bucket(keys: string[], putError?: Error) {
        const sent: Array<{ type: string; input: Record<string, unknown> }> = [];
        const s3 = {
            send: vi.fn((command: unknown) => {
                if (command instanceof HeadObjectCommand) {
                    sent.push({ type: "head", input: command.input as unknown as Record<string, unknown> });
                    return keys.includes(command.input.Key as string) ? Promise.resolve({}) : Promise.reject(notFound);
                }
                if (command instanceof PutObjectCommand) {
                    sent.push({ type: "put", input: command.input as unknown as Record<string, unknown> });
                    return putError ? Promise.reject(putError) : Promise.resolve({});
                }
                throw new Error("Unexpected S3 command in test");
            }),
        } as unknown as S3;
        return { fs: new S3FileSystem(s3, "bucket"), sent };
    }

    it("fileExists matches the exact key only: 'a.wam.bak' or a folder 'a.wam/' does not count", async () => {
        const { fs } = bucket(["rooms/a.wam.bak", "rooms/a.wam/inner.json"]);
        expect(await fs.fileExists("rooms/a.wam")).toBe(false);
        expect(await fs.fileExists("rooms/a.wam.bak")).toBe(true);
    });

    it("creates the file with a conditional put (If-None-Match: *) when the key is not there", async () => {
        const { fs, sent } = bucket(["rooms/a.wam.bak"]);
        expect(await fs.writeStringAsFileIfAbsent("rooms/a.wam", "{}")).toBe(true);
        expect(sent.find((c) => c.type === "put")?.input.IfNoneMatch).toBe("*");
    });

    it("writes nothing when the key exists", async () => {
        const { fs, sent } = bucket(["rooms/a.wam"]);
        expect(await fs.writeStringAsFileIfAbsent("rooms/a.wam", "{}")).toBe(false);
        expect(sent.some((c) => c.type === "put")).toBe(false);
    });

    it("answers false when S3 itself refuses the conditional put (another instance created it first)", async () => {
        const { fs } = bucket([], precondition);
        expect(await fs.writeStringAsFileIfAbsent("rooms/a.wam", "{}")).toBe(false);
    });

    it("deleting a folder path without a trailing slash deletes its contents; a file already gone succeeds quietly", async () => {
        const sent: string[] = [];
        const s3 = {
            send: vi.fn((command: unknown) => {
                const name = (command as { constructor: { name: string } }).constructor.name;
                sent.push(name);
                if (command instanceof HeadObjectCommand) return Promise.reject(notFound); // "rooms" is not a file
                if (name === "ListObjectsV2Command")
                    return Promise.resolve({ Contents: [{ Key: "rooms/a.wam" }], IsTruncated: false });
                return Promise.resolve({});
            }),
        } as unknown as S3;
        await new S3FileSystem(s3, "bucket").deleteFiles("rooms");
        expect(sent).toContain("DeleteObjectsCommand");

        const goneSent: string[] = [];
        const s3Gone = {
            send: vi.fn((command: unknown) => {
                goneSent.push((command as { constructor: { name: string } }).constructor.name);
                if (command instanceof HeadObjectCommand) return Promise.reject(notFound);
                return Promise.resolve({ Contents: [], IsTruncated: false });
            }),
        } as unknown as S3;
        await expect(new S3FileSystem(s3Gone, "bucket").deleteFiles("rooms/already-gone.wam")).resolves.toBeUndefined();
    });

    it("passes any other S3 error on", async () => {
        const { fs } = bucket([], new Error("boom"));
        await expect(fs.writeStringAsFileIfAbsent("rooms/a.wam", "{}")).rejects.toThrow("boom");
    });
});
