import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import * as fs from "fs-extra";
import type * as unzipper from "unzipper";
import type { Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskFileSystem } from "../DiskFileSystem";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
});

describe("a disk write that stops partway", () => {
    let directory: string;
    let disk: DiskFileSystem;

    beforeEach(async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "map-storage-"));
        disk = new DiskFileSystem(directory);
        await disk.writeStringAsFile("room/map.wam", "earlier");
    });
    afterEach(async () => {
        vi.restoreAllMocks();
        await fs.rm(directory, { recursive: true, force: true });
    });

    const untouched = async () => {
        expect(await disk.readFileAsString("room/map.wam")).toBe("earlier");
        expect(await fs.readdir(path.join(directory, "room"))).toEqual(["map.wam"]);
    };

    it("leaves the earlier file when a ZIP entry breaks off", async () => {
        const entry = {
            stream: () =>
                Readable.from(
                    (function* () {
                        yield "half";
                        throw new Error("disk full");
                    })()
                ),
        } as unknown as unzipper.File;
        await expect(disk.writeFile(entry, "room/map.wam")).rejects.toThrow("disk full");
        await untouched();
    });

    it.each(["text", "bytes"])("leaves the earlier file when %s cannot be put in place", async (kind) => {
        vi.spyOn(fs.promises, "rename").mockRejectedValueOnce(new Error("disk full"));
        const write =
            kind === "text"
                ? disk.writeStringAsFile("room/map.wam", "later")
                : disk.writeByteArrayAsFile("room/map.wam", new TextEncoder().encode("later"));
        await expect(write).rejects.toThrow("disk full");
        await untouched();
    });

    it.each(["text", "bytes", "ZIP entry"])("rejects, never throws, for a bad path (%s)", async (kind) => {
        const bad = "room/a..b.png";
        const write = () =>
            kind === "text"
                ? disk.writeStringAsFile(bad, "x")
                : kind === "bytes"
                ? disk.writeByteArrayAsFile(bad, new Uint8Array())
                : disk.writeFile({} as unzipper.File, bad);
        // A throw here would skip the caller's wait for the writes already started.
        const started = write();
        await expect(started).rejects.toThrow("Invalid path");
    });

    it("keeps who may read a file, and writes through a link", async () => {
        const file = path.join(directory, "room/map.wam");
        await fs.chmod(file, 0o666);
        await fs.symlink(file, path.join(directory, "linked.wam"));
        await disk.writeStringAsFile("linked.wam", "later");
        expect((await fs.lstat(path.join(directory, "linked.wam"))).isSymbolicLink()).toBe(true);
        expect(await disk.readFileAsString("room/map.wam")).toBe("later");
        expect((await fs.stat(file)).mode & 0o777).toBe(0o666);
    });

    it.each(["text", "bytes", "ZIP entry"])("lets nobody else read %s while it replaces a file", async (kind) => {
        const file = path.join(directory, "room/map.wam");
        await fs.chmod(file, 0o640);
        // Looked at once the content is in, just before the earlier file's access is copied over.
        const spied = disk as unknown as { copyAccess: (from: string, to: string, mode: number) => Promise<void> };
        const copyAccess = spied.copyAccess.bind(disk);
        let whileWritten: number | undefined;
        vi.spyOn(spied, "copyAccess").mockImplementationOnce(async (from, temporary, mode) => {
            whileWritten = (await fs.promises.stat(temporary)).mode & 0o777;
            await copyAccess(from, temporary, mode);
        });
        const entry = { stream: () => Readable.from(["later"]) } as unknown as unzipper.File;
        if (kind === "text") await disk.writeStringAsFile("room/map.wam", "later");
        else if (kind === "bytes") await disk.writeByteArrayAsFile("room/map.wam", new TextEncoder().encode("later"));
        else await disk.writeFile(entry, "room/map.wam");
        expect(whileWritten).toBe(0o600);
        expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
    });

    function writeAs(kind: string, content: string) {
        const entry = { stream: () => Readable.from([content]) } as unknown as unzipper.File;
        if (kind === "text") return disk.writeStringAsFile("room/map.wam", content);
        if (kind === "bytes") return disk.writeByteArrayAsFile("room/map.wam", new TextEncoder().encode(content));
        return disk.writeFile(entry, "room/map.wam");
    }

    // Access lists need the acl tools and a file system that keeps them.
    const hasAccessLists = spawnSync("setfacl", ["--version"]).status === 0;
    const accessList = (file: string) => execFileSync("getfacl", ["-n", "-c", "-p", file], { encoding: "utf-8" });

    it.runIf(hasAccessLists).each(["text", "bytes", "ZIP entry"])(
        "keeps the access list of a file it replaces with %s",
        async (kind) => {
            const file = path.join(directory, "room/map.wam");
            await fs.chmod(file, 0o600);
            // One more reader, and nothing for the owning group: the mode alone cannot say that.
            execFileSync("setfacl", ["-m", "u:65534:r--,g::---,m::r--", file]);
            const before = accessList(file);
            await writeAs(kind, "later");
            expect(accessList(file)).toBe(before);
            expect(await disk.readFileAsString("room/map.wam")).toBe("later");
        }
    );

    /** Runs with only the given folder to find programs in. */
    async function withPrograms<T>(folder: string, run: () => Promise<T>): Promise<T> {
        const found = process.env.PATH;
        process.env.PATH = folder;
        try {
            return await run();
        } finally {
            // eslint-disable-next-line require-atomic-updates
            process.env.PATH = found;
        }
    }

    it("gives the mode alone where there is no cp", async () => {
        const file = path.join(directory, "room/map.wam");
        await fs.chmod(file, 0o640);
        await withPrograms(directory, () => disk.writeStringAsFile("room/map.wam", "later"));
        expect(await disk.readFileAsString("room/map.wam")).toBe("later");
        expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
    });

    it("keeps the earlier file when its access cannot be copied", async () => {
        const programs = path.join(directory, "programs");
        await fs.mkdir(programs);
        await fs.writeFile(path.join(programs, "cp"), "#!/bin/sh\necho no space >&2\nexit 1\n", { mode: 0o755 });
        const before = await disk.readFileAsString("room/map.wam");
        await expect(withPrograms(programs, () => disk.writeStringAsFile("room/map.wam", "later"))).rejects.toThrow(
            "no space"
        );
        expect(await disk.readFileAsString("room/map.wam")).toBe(before);
        expect(await fs.readdir(path.join(directory, "room"))).toEqual(["map.wam"]);
    });

    // The file as another group would hold it: a test cannot count on belonging to two.
    const inAnotherGroup = async () => {
        const file = path.join(directory, "room/map.wam");
        await fs.chmod(file, 0o640);
        const real = await fs.promises.stat(file);
        const copy = Object.create(Object.getPrototypeOf(real) as object) as fs.Stats;
        const other = Object.assign(copy, real, { gid: real.gid + 1 });
        const stat = fs.promises.stat.bind(fs.promises);
        let answered = false;
        // Once, and only for the room's file: its history is written first, and looks at other paths.
        vi.spyOn(fs.promises, "stat").mockImplementation((async (target: string) => {
            if (target !== file || answered) return stat(target);
            answered = true;
            return other;
        }) as typeof fs.promises.stat);
        return { file, real };
    };

    it("gives the new file the group of the one it replaces", async () => {
        const { file, real } = await inAnotherGroup();
        const chown = vi.spyOn(fs.promises, "chown").mockResolvedValue(undefined);
        await disk.writeStringAsFile("room/map.wam", "later");
        expect(chown.mock.calls).toEqual([[expect.stringContaining(".wam-create-"), real.uid, real.gid + 1]]);
        expect(await disk.readFileAsString("room/map.wam")).toBe("later");
        expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
    });

    it("writes in place where the new file cannot be given that group", async () => {
        const { file, real } = await inAnotherGroup();
        const refused = Object.assign(new Error("EPERM"), { code: "EPERM" });
        vi.spyOn(fs.promises, "chown").mockRejectedValue(refused);
        await disk.writeStringAsFile("room/map.wam", "later");
        expect((await fs.stat(file)).ino).toBe(real.ino);
        expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
        expect(await fs.readdir(path.join(directory, "room"))).toEqual(["map.wam"]);
        expect(await disk.readFileAsString("room/map.wam")).toBe("later");
    });

    it("creates the target of a link that points nowhere, and keeps the link", async () => {
        const link = path.join(directory, "linked.wam");
        await fs.symlink(path.join(directory, "room/absent.wam"), link);
        await disk.writeStringAsFile("linked.wam", "later");
        expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
        expect(await disk.readFileAsString("room/absent.wam")).toBe("later");
    });

    it("creates through a link that points nowhere, and never over a file", async () => {
        const link = path.join(directory, "linked.wam");
        await fs.symlink(path.join(directory, "room/absent.wam"), link);
        await expect(disk.writeStringAsFileIfAbsent("linked.wam", "new")).resolves.toBe(true);
        expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
        expect(await disk.readFileAsString("room/absent.wam")).toBe("new");
        await expect(disk.writeStringAsFileIfAbsent("linked.wam", "other")).resolves.toBe(false);
    });

    it("writes a file that may only be written in place, as its access cannot be copied", async () => {
        const file = path.join(directory, "room/map.wam");
        const { ino } = await fs.stat(file);
        // Root may read anything, so the refusal is made here.
        vi.spyOn(fs.promises, "access").mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "EACCES" }));

        await disk.writeStringAsFile("room/map.wam", "later");

        expect(await fs.readFile(file, "utf-8")).toBe("later");
        expect((await fs.stat(file)).ino).toBe(ino);
    });

    it("creates through as long a chain of links as a plain write follows", async () => {
        let target = path.join(directory, "room/end.wam");
        for (let i = 0; i < 12; i++) {
            const link = path.join(directory, `chain${i}.wam`);
            // eslint-disable-next-line no-await-in-loop
            await fs.symlink(target, link);
            target = link;
        }
        await expect(disk.writeStringAsFileIfAbsent("chain11.wam", "new")).resolves.toBe(true);
        expect(await disk.readFileAsString("room/end.wam")).toBe("new");
    });

    it("creates from the folder a link really is in, through a chain of broken links", async () => {
        await fs.mkdirp(path.join(directory, "real/deep"));
        await fs.symlink(path.join(directory, "real/deep"), path.join(directory, "alias"));
        await fs.symlink("../second.wam", path.join(directory, "real/deep/first.wam"));
        await fs.symlink("room/absent.wam", path.join(directory, "real/second.wam"));
        await fs.mkdirp(path.join(directory, "real/room"));
        await expect(disk.writeStringAsFileIfAbsent("alias/first.wam", "new")).resolves.toBe(true);
        expect(await disk.readFileAsString("real/room/absent.wam")).toBe("new");
        expect(await disk.readFileAsString("alias/first.wam")).toBe("new");
    });

    it("creates on a disk without hard links, never over a file", async () => {
        const refused = Object.assign(new Error("EPERM"), { code: "EPERM" });
        vi.spyOn(fs.promises, "link").mockRejectedValue(refused);
        await expect(disk.assertCanCreate()).resolves.toBeUndefined();
        await expect(disk.writeStringAsFileIfAbsent("room/new.wam", "new")).resolves.toBe(true);
        await expect(disk.writeStringAsFileIfAbsent("room/map.wam", "other")).resolves.toBe(false);
        expect(await disk.readFileAsString("room/new.wam")).toBe("new");
        expect(await fs.readdir(path.join(directory, "room"))).toEqual(["map.wam", "new.wam"]);
    });

    it("does not copy a file that is still being written", async () => {
        await fs.writeFile(path.join(directory, "room/.wam-create-00000000-0000-0000-0000-000000000000.tmp"), "half");
        await disk.copy("room", "copy");
        expect(await fs.readdir(path.join(directory, "copy"))).toEqual(["map.wam"]);
    });

    it.each(["EBUSY", "EACCES", "EROFS"])("writes in place where the file cannot be swapped (%s)", async (code) => {
        vi.spyOn(fs.promises, "rename").mockRejectedValueOnce(Object.assign(new Error(code), { code }));
        await disk.writeStringAsFile("room/map.wam", "later");
        expect(await disk.readFileAsString("room/map.wam")).toBe("later");
        expect(await fs.readdir(path.join(directory, "room"))).toEqual(["map.wam"]);
    });

    it("replaces the file when the write completes", async () => {
        await disk.writeStringAsFile("room/map.wam", "later");
        expect(await disk.readFileAsString("room/map.wam")).toBe("later");
        expect(await disk.listFiles("room")).toEqual(["map.wam"]);
    });
});

describe("serving a file from disk", () => {
    let directory: string;

    beforeEach(async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "map-storage-"));
    });
    afterEach(async () => {
        await fs.rm(directory, { recursive: true, force: true });
    });

    async function served(key: string) {
        const next = vi.fn();
        new DiskFileSystem(directory).serveStaticFile(key, {} as Response, next);
        await vi.waitFor(() => expect(next).toHaveBeenCalled());
        return next.mock.calls[0] as unknown[];
    }

    it("serves an absent room file as not found", async () => {
        await expect(served("room/map.wam")).resolves.toEqual([]);
    });

    it("does not serve a file it cannot look up as not found", async () => {
        // A link to itself: the lookup fails without saying whether a file is there.
        await fs.symlink("map.wam", path.join(directory, "map.wam"));
        expect((await served("map.wam"))[0]).toMatchObject({ code: "ELOOP" });
    });
});
