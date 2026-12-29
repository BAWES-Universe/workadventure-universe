import { createHash } from "node:crypto";
import { Metadata } from "@grpc/grpc-js";
import type { ServerUnaryCall } from "@grpc/grpc-js";
import { wamFileMigration } from "@workadventure/map-editor/src/Migrations/WamFileMigration";
import type { EditMapCommandsArrayMessage, UpdateMapToNewestWithKeyMessage } from "@workadventure/messages";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapStorageServer } from "../MapStorageServer";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
});

const { readFileAsString, getGameMap, rememberWamUrl } = vi.hoisted(() => ({
    readFileAsString: vi.fn(),
    getGameMap: vi.fn(),
    rememberWamUrl: vi.fn(),
}));
vi.mock("../fileSystem", () => ({ fileSystem: { readFileAsString } }));
vi.mock("../MapsManager", () => ({
    mapsManager: { getGameMap, getCommandsNewerThan: () => [], rememberWamUrl },
}));
vi.mock("../Modules/HookManager", () => ({ hookManager: {} }));

const wam = { version: "1.0.0", mapUrl: "./map.tmj", areas: [], entities: {}, entityCollections: [] };
const sendMetadata = vi.fn<(response: Metadata) => void>();

function sync(snapshot?: unknown): Promise<EditMapCommandsArrayMessage> {
    const metadata = new Metadata();
    if (snapshot) metadata.set("x-wam-sha256", createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"));
    const request = { mapKey: "http://localhost/universe/world/room/map.wam", updateMapToNewestMessage: {} };
    type SyncCall = ServerUnaryCall<UpdateMapToNewestWithKeyMessage, EditMapCommandsArrayMessage>;
    const call: Partial<SyncCall> = { request, metadata, sendMetadata };
    return new Promise((resolve, reject) => {
        mapStorageServer.handleUpdateMapToNewestMessage(call as SyncCall, (error, result) => {
            if (error || !result) reject(error instanceof Error ? error : new Error("Missing sync result"));
            else resolve(result);
        });
    });
}

describe("WAM recovery snapshot", () => {
    beforeEach(() => {
        getGameMap.mockReset();
        sendMetadata.mockClear();
        readFileAsString.mockReset().mockResolvedValue(JSON.stringify(wam, null, 2));
    });

    it("does not read storage for normal joins and older clients", async () => {
        await expect(sync()).resolves.toEqual({ editMapCommands: [] });
        expect(readFileAsString).not.toHaveBeenCalled();
        expect(sendMetadata).not.toHaveBeenCalled();
    });

    it("notes the address the room is edited under, to ask for a reload if its file is replaced", async () => {
        await sync();
        expect(rememberWamUrl).toHaveBeenCalledWith(
            "universe/world/room/map.wam",
            "http://localhost/universe/world/room/map.wam"
        );
    });

    it("accepts both the original JSON and the editor's migrated copy", async () => {
        await expect(sync(wam)).resolves.toEqual({ editMapCommands: [] });
        const loaded = wamFileMigration.migrate(wam);
        getGameMap.mockReturnValue({ getLastCommandId: () => undefined, getWam: () => loaded });
        await expect(sync(loaded)).resolves.toEqual({ editMapCommands: [] });
        expect(readFileAsString).toHaveBeenCalledTimes(2);
        expect(sendMetadata.mock.calls.map(([reply]) => reply.get("x-wam-verified-sha256"))).toEqual(
            [wam, loaded].map((value) => [createHash("sha256").update(JSON.stringify(value)).digest("hex")])
        );
    });

    it("refuses a stale editor copy after a replacement reset the command queue", async () => {
        getGameMap.mockReturnValue({ getLastCommandId: () => undefined, getWam: () => wam });
        readFileAsString.mockResolvedValueOnce(JSON.stringify({ ...wam, mapUrl: "./other.tmj" }));
        await expect(sync(wam)).rejects.toThrow("WAM changed");
        expect(sendMetadata).not.toHaveBeenCalled();
    });

    it("also waits for newer live edits to be persisted", async () => {
        getGameMap.mockReturnValue({
            getLastCommandId: () => undefined,
            getWam: () => ({ ...wam, areas: [{ id: "new" }] }),
        });
        await expect(sync(wam)).rejects.toThrow("WAM changed");
    });

    it("retries after an unavailable storage read", async () => {
        readFileAsString.mockRejectedValueOnce(new Error("storage unavailable"));
        await expect(sync(wam)).rejects.toThrow("storage unavailable");
        await expect(sync(wam)).resolves.toEqual({ editMapCommands: [] });
    });
});
