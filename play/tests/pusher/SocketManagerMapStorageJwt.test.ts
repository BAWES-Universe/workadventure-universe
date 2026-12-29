import { describe, expect, it, vi } from "vitest";
import Jwt from "jsonwebtoken";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});

const { fetchMapDetails } = vi.hoisted(() => ({ fetchMapDetails: vi.fn() }));
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));
vi.mock("../../src/pusher/services/AdminService", () => ({ adminService: { fetchMapDetails } }));

import type { Socket } from "../../src/pusher/services/SocketManager";
import { socketManager } from "../../src/pusher/services/SocketManager";

describe("the pass for a room's uploaded files", () => {
    it("is made for the room's file, also in a members-only room", async () => {
        const roomId = "http://play.test/@/uni/world/members-only";
        fetchMapDetails.mockResolvedValue({ wamUrl: "http://maps.test/room/map.wam" });
        const client = { getUserData: () => ({ roomId, tags: ["member"] }) } as unknown as Socket;

        const token = await socketManager.handleMapStorageJwtQuery(client);

        expect(fetchMapDetails).toHaveBeenCalledWith(roomId, undefined, undefined, true);
        expect(Jwt.decode(token)).toMatchObject({ wamUrl: "http://maps.test/room/map.wam", tags: ["member"] });
    });
});
