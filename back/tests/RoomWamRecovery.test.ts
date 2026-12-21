import { afterEach, describe, expect, it, vi } from "vitest";
import type { WAMFileFormat } from "@workadventure/map-editor";
import { mapFetcher } from "@workadventure/map-editor/src/MapFetcher";
import { JoinRoomMessage } from "@workadventure/messages";
import type { UserSocket } from "../src/Model/User";
import { adminApi } from "../src/Services/AdminApi";
import { SocketManager } from "../src/Services/SocketManager";

vi.mock("../src/Enum/EnvironmentVariable", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/Enum/EnvironmentVariable")>()),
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
        const write = vi.fn();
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
        expect(write).toHaveBeenCalledWith(
            expect.objectContaining({ message: expect.objectContaining({ $case: "refreshRoomMessage" }) })
        );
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
