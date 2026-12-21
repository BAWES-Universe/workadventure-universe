import { afterEach, describe, expect, it, vi } from "vitest";
import type { WAMFileFormat } from "@workadventure/map-editor";
import { mapFetcher } from "@workadventure/map-editor/src/MapFetcher";
import type { ServerToClientMessage } from "@workadventure/messages";
import { JoinRoomMessage } from "@workadventure/messages";
import type * as EnvironmentVariable from "../src/Enum/EnvironmentVariable";
import type { UserSocket } from "../src/Model/User";
import { adminApi } from "../src/Services/AdminApi";
import { SocketManager } from "../src/Services/SocketManager";

vi.mock("../src/Enum/EnvironmentVariable", async (importOriginal) => ({
    ...(await importOriginal<typeof EnvironmentVariable>()),
    ADMIN_API_URL: "https://admin.example.test/",
    PUBLIC_MAP_STORAGE_URL: "https://maps.example.test",
}));

const roomId = "https://play.example.test/@/acme/main/lobby";
const bare = { group: "acme/main", mapUrl: "https://maps.example.test/old.tmj", editable: false };
const restored = { group: bare.group, wamUrl: "https://maps.example.test/lobby/map.wam", editable: true };
const wam: WAMFileFormat = {
    version: "1.0.0",
    mapUrl: "./floor.tmj",
    settings: { megaphone: { enabled: false } },
    entityCollections: [],
    entities: {},
    areas: [
        {
            id: "office",
            name: "Office",
            visible: true,
            x: 0,
            y: 0,
            width: 128,
            height: 128,
            properties: [{ id: "max", type: "maxUsersInAreaPropertyData", maxUsers: 2 }],
        },
    ],
};

describe("GameRoom after a map-storage restart", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("keeps the resident and restores the saved areas, map and settings without waiting for another join", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockRejectedValueOnce(new Error("503"))
            .mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBeUndefined();
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const resident = await room.join(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        await vi.advanceTimersByTimeAsync(2000);
        expect(room.wamUrl).toBeUndefined();
        await vi.advanceTimersByTimeAsync(4000);

        expect(room.wamUrl).toBe(restored.wamUrl);
        expect(room.mapUrl).toBe("https://maps.example.test/lobby/floor.tmj");
        expect(room.wamSettings).toEqual(wam.settings);
        expect(room.getUserByUuid("resident")).toBe(resident);
        expect(room.getAreaPropertyVariables()).toMatchObject([{ areaId: "office", propertyId: "max", value: "1" }]);
        expect(manager.getLoadedRoomsByWamUrl([restored.wamUrl])).toEqual([room]);
        expect(write.mock.calls.some(([{ message }]) => message?.$case === "refreshRoomMessage")).toBe(true);
        await vi.advanceTimersByTimeAsync(120000);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(details).toHaveBeenCalledTimes(3);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("bounds background retries but still rechecks a fallback once across concurrent lookups", async () => {
        vi.useFakeTimers();
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const read = vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId, userUuid: "bot-1", tag: ["bot"], positionMessage: { x: 32, y: 32 } })
        );
        await vi.advanceTimersByTimeAsync(300000);
        expect(details).toHaveBeenCalledTimes(7);
        expect(read).not.toHaveBeenCalled();
        details.mockClear().mockResolvedValue(restored);
        const [first, second] = await Promise.all([manager.getOrCreateRoom(roomId), manager.getOrCreateRoom(roomId)]);
        expect(first).toBe(room);
        expect(second).toBe(room);
        expect(first.wamUrl).toBe(restored.wamUrl);
        expect(details).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("discards an old WAM as soon as a new map selection starts, even while its details are pending", async () => {
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const room = await manager.getOrCreateRoom(roomId);
        const refresh = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
        const newer = { ...bare, mapUrl: "https://maps.example.test/new.tmj" };
        let finishSelection!: (value: typeof newer) => void;
        const selection = new Promise<typeof newer>((resolve) => {
            finishSelection = resolve;
        });
        let change!: Promise<number>;
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockImplementationOnce(() => {
                // Orbit starts switching maps while storage is answering the earlier request.
                details.mockReturnValueOnce(selection);
                change = room.incrementVersion();
                return Promise.resolve(wam);
            })
            .mockResolvedValue({ ...wam, mapUrl: newer.mapUrl });

        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(room.wamUrl).toBeUndefined();
        expect(room.getAreaPropertyVariables()).toEqual([]);
        expect(refresh).not.toHaveBeenCalled();
        // A second lookup during the selection must not attach the previous overlay either.
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(read).toHaveBeenCalledTimes(1);
        finishSelection(newer);
        await change;
        expect(room.mapUrl).toBe(newer.mapUrl);
        expect((await manager.getOrCreateRoom(roomId)).wamUrl).toBe(restored.wamUrl);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("keeps an existing room usable when either recovery request fails and retries on the next lookup", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails")
            .mockResolvedValueOnce(bare)
            .mockRejectedValueOnce(new Error("timeout"))
            .mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockRejectedValueOnce(new Error("503")).mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(room.wamUrl).toBeUndefined();
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(room.wamUrl).toBe(restored.wamUrl);
    });

    it("does not cache a failed initial read when the WAM address is known", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockRejectedValueOnce(new Error("503")).mockResolvedValue(wam);
        await expect(manager.getOrCreateRoom(roomId)).rejects.toThrow("503");
        expect(manager.getWorlds().has(roomId)).toBe(false);
        expect((await manager.getOrCreateRoom(roomId)).wamUrl).toBe(restored.wamUrl);
    });

    it("leaves a bare start or sign-in map alone", async () => {
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue({ ...bare, group: null });
        const room = await manager.getOrCreateRoom(roomId);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(details).toHaveBeenCalledTimes(1);
    });
});
