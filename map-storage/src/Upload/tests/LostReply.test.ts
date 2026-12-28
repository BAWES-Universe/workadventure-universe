import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileSystem } from "../../fileSystem";
import { mapsManager } from "../../MapsManager";
import type { MapListService } from "../../Services/MapListService";
import { UploadController } from "../UploadController";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
const queueRemovalRepairs = vi.fn();
vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.USE_DOMAIN_NAME_IN_PATH = "false";
});
vi.mock("../../Services/Authentication", () => ({
    passportAuthenticator: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../Services/UploadDetector", () => ({
    uploadDetector: { refresh },
}));

const key = "universe/world/room/map.wam";
const initial = JSON.stringify({ version: "1.0.0", mapUrl: "old.tmj", entities: {}, areas: [], entityCollections: [] });

// A store that returns no ETag, so no write can be made conditional. The write lands, then its reply is lost.
describe("a map switch whose write reply is lost, on a store without ETags", () => {
    const lateWriteChecksMs = UploadController.lateWriteChecksMs;
    let server: Server;
    let url: string;
    let stored: string;
    let unreadable: boolean;

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        stored = initial;
        unreadable = false;
        refresh.mockReset().mockResolvedValue(undefined);
        queueRemovalRepairs.mockReset().mockResolvedValue(undefined);
        vi.spyOn(fileSystem, "readFileAsString").mockImplementation(() =>
            unreadable ? Promise.reject(new Error("unreachable")) : Promise.resolve(stored)
        );
        vi.spyOn(fileSystem, "writeStringAsFile").mockImplementation((...[, content]) => {
            stored = content;
            return Promise.resolve();
        });
        vi.spyOn(fileSystem, "writeStringAsFileIfAbsent").mockResolvedValue(true);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(console, "info").mockImplementation(() => undefined);
        const app = express();
        app.use(express.json({ type: ["application/json", "application/json-patch+json"] }));
        new UploadController(app, fileSystem, {
            updateWAMFileInCache: vi.fn().mockResolvedValue(undefined),
            queueRemovalRepairs,
            noteUnrepaired: vi.fn().mockResolvedValue(undefined),
            whileWriting: (_domain: string, _path: string, write: () => Promise<unknown>) => write(),
        } as unknown as MapListService);
        server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test server address");
        url = `http://127.0.0.1:${address.port}/${key}`;
    });

    afterEach(() => {
        UploadController.lateWriteChecksMs = lateWriteChecksMs;
        server.close();
        server.closeAllConnections();
        mapsManager.clearAfterUpload(key);
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    // An edit waiting for the next autosave.
    async function placeChair() {
        const map = await mapsManager.getOrLoadGameMap(key);
        await mapsManager.executeCommand(key, "localhost", {
            commandId: "place-chair",
            execute: () => {
                const wam = map.getWam();
                if (!wam) throw new Error("Missing WAM");
                wam.entities.chair = { x: 1, y: 2, prefabRef: { collectionName: "Furniture", id: "chair" } };
                return Promise.resolve();
            },
        });
    }

    async function switchMap(replyLost: () => void) {
        await placeChair();
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((...[, content]) => {
            stored = content;
            replyLost();
            return Promise.reject(new Error("reply lost"));
        });
        return fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
        });
    }

    it("merges a switch that lands after it was read back as missing, instead of saving the old map over it", async () => {
        let late = "";
        const response = await switchMap(() => {
            late = stored;
            stored = initial;
        });
        expect(response.status).toBe(500);
        stored = late;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(JSON.parse(stored)).toMatchObject(written());
        expect((await mapsManager.getOrLoadGameMap(key)).getWam()).toMatchObject(written());
    });

    it("protects a map that was not in memory when the reply was lost", async () => {
        let late = "";
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((...[, content]) => {
            late = content;
            return Promise.reject(new Error("reply lost"));
        });
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
        });
        expect(response.status).toBe(500);
        await placeChair();
        stored = late;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(JSON.parse(stored)).toMatchObject(written());
    });

    it("announces a switch that lands late on a room nobody has open", async () => {
        UploadController.lateWriteChecksMs = [20, 20, 20, 20, 20];
        let late = "";
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((...[, content]) => {
            late = content;
            return Promise.reject(new Error("reply lost"));
        });
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
        });
        expect(response.status).toBe(500);
        expect(refresh).not.toHaveBeenCalled();
        queueRemovalRepairs.mockClear();
        stored = late;
        await vi.advanceTimersByTimeAsync(20);
        expect(refresh).toHaveBeenCalledOnce();
        expect(queueRemovalRepairs).toHaveBeenCalledWith(expect.any(String), [key]);
    });

    it("announces when the file was saved over before the late look", async () => {
        UploadController.lateWriteChecksMs = [50];
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("reply lost"));
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
        });
        expect(response.status).toBe(500);
        // Landed, then edited: the text is neither the old one nor the one written.
        stored = JSON.stringify({ ...JSON.parse(initial), mapUrl: "new.tmj", metadata: { name: "Edited" } });
        await vi.advanceTimersByTimeAsync(50);
        expect(refresh).toHaveBeenCalledOnce();
    });

    it("watches a switch whose read-back failed too, and forgets the watch once it has looked", async () => {
        UploadController.lateWriteChecksMs = [50];
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce(() => {
            unreadable = true;
            return Promise.reject(new Error("reply lost"));
        });
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
        });
        expect(response.status).toBe(500);
        expect(refresh).toHaveBeenCalledOnce();
        unreadable = false;
        stored = JSON.stringify({ ...JSON.parse(initial), mapUrl: "new.tmj" });
        await vi.advanceTimersByTimeAsync(50);
        expect(refresh).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(150);
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it("stops watching for a lost switch once a retry succeeds", async () => {
        UploadController.lateWriteChecksMs = [50];
        const patch = () =>
            fetch(url, {
                method: "PATCH",
                headers: { "Content-Type": "application/json-patch+json" },
                body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
            });
        vi.mocked(fileSystem.writeStringAsFile).mockRejectedValueOnce(new Error("reply lost"));
        expect((await patch()).status).toBe(500);
        expect((await patch()).status).toBe(200);
        await vi.advanceTimersByTimeAsync(150);
        expect(refresh).toHaveBeenCalledOnce();
    });

    it("still repairs a half written file after a lost reply", async () => {
        expect((await switchMap(() => (stored = initial))).status).toBe(500);
        // The next save stops half way, as on a full disk.
        stored = initial.slice(0, 10);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(JSON.parse(stored)).toMatchObject({ mapUrl: "old.tmj", entities: { chair: { x: 1 } } });
    });

    it("writes an open map again when a switch stops half way and is reported as failed", async () => {
        await mapsManager.getOrLoadGameMap(key);
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((...[, content]) => {
            stored = content.slice(0, 10);
            return Promise.reject(new Error("disk full"));
        });
        const response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json-patch+json" },
            body: JSON.stringify([{ op: "replace", path: "/mapUrl", value: "new.tmj" }]),
        });
        expect(response.status).toBe(500);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(JSON.parse(stored)).toMatchObject({ mapUrl: "old.tmj" });
    });

    async function replace() {
        unreadable = false;
        vi.mocked(fileSystem.writeStringAsFile).mockImplementationOnce((...[, content]) => {
            stored = content;
            unreadable = true;
            return Promise.reject(new Error("reply lost"));
        });
        const response = await fetch(url, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: initial.replace("old.tmj", "new.tmj"),
        });
        expect(response.status).toBe(500);
        unreadable = false;
    }

    it("announces a replacement it could not confirm, once the open map shows it landed", async () => {
        await mapsManager.getOrLoadGameMap(key);
        await replace();
        expect(refresh).not.toHaveBeenCalled();
        expect((await mapsManager.getOrLoadGameMap(key)).getWam()).toMatchObject({ mapUrl: "new.tmj" });
        expect(refresh).toHaveBeenCalledOnce();
        expect(queueRemovalRepairs).toHaveBeenCalledWith(expect.any(String), [key]);
    });

    it("announces an unconfirmed replacement of a map nobody has open", async () => {
        await replace();
        expect(refresh).toHaveBeenCalledOnce();
        expect(queueRemovalRepairs).toHaveBeenCalledWith(expect.any(String), [key]);
    });

    it("keeps watching when the first look still shows the old file", async () => {
        UploadController.lateWriteChecksMs = [20, 200];
        await replace();
        stored = initial;
        expect(refresh).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(20);
        expect(refresh).toHaveBeenCalledTimes(2);
        stored = initial.replace("old.tmj", "new.tmj");
        await vi.advanceTimersByTimeAsync(200);
        expect(refresh).toHaveBeenCalledTimes(3);
    });

    it("keeps a later edit that the late write replaces, although nothing changed in the editor since", async () => {
        expect((await switchMap(() => (stored = initial))).status).toBe(500);
        const late = stored.replace('"entities":{}', '"entities":{}').replace("old.tmj", "new.tmj");
        await vi.advanceTimersByTimeAsync(15_000);
        expect(JSON.parse(stored)).toMatchObject({ entities: { chair: { x: 1 } } });
        stored = late;
        await vi.advanceTimersByTimeAsync(15_000);
        expect(JSON.parse(stored)).toMatchObject({ mapUrl: "new.tmj" });
        // The chair is either still in the file or in a copy beside it.
        const kept = vi.mocked(fileSystem.writeStringAsFileIfAbsent).mock.calls.map(([, content]) => content);
        expect([stored, ...kept].some((content) => content.includes("chair"))).toBe(true);
        expect(kept.length).toBeGreaterThan(0);
    });

    const written = () => ({ mapUrl: "new.tmj", entities: { chair: { x: 1 } } });

    it("answers success once the file reads back, and never autosaves the old map over it", async () => {
        expect((await switchMap(() => undefined)).status).toBe(200);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(JSON.parse(stored)).toMatchObject(written());
        expect((await mapsManager.getOrLoadGameMap(key)).getWam()).toMatchObject(written());
    });

    it("writes nothing over it while it cannot be read back", async () => {
        expect((await switchMap(() => (unreadable = true))).status).toBe(500);
        await vi.advanceTimersByTimeAsync(30_000);
        await expect(mapsManager.getOrLoadGameMap(key)).rejects.toThrow("unreachable");
        expect(JSON.parse(stored)).toMatchObject(written());
        unreadable = false;
        await vi.advanceTimersByTimeAsync(30_000);
        expect((await mapsManager.getOrLoadGameMap(key)).getWam()).toMatchObject(written());
        expect(JSON.parse(stored)).toMatchObject(written());
    });
});
