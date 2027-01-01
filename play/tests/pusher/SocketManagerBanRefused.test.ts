import { beforeEach, describe, expect, it, vi } from "vitest";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});

const { banUserByUuid } = vi.hoisted(() => ({ banUserByUuid: vi.fn() }));
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));
vi.mock("../../src/pusher/services/AdminService", () => ({ adminService: { banUserByUuid } }));

import { AxiosError, type AxiosResponse } from "axios";
import { Permission } from "@workadventure/shared-utils/src/Permissions/permissions";
import type { Socket } from "../../src/pusher/services/SocketManager";
import { socketManager } from "../../src/pusher/services/SocketManager";

const room = "http://play.test/@/uni/world/room";
const banner = {
    getUserData: () => ({ userUuid: "banner", roomId: room, permissions: 2 ** Permission.BAN_AND_APPEALS }),
} as unknown as Socket;

const refused = (status: number) =>
    new AxiosError("refused", undefined, undefined, undefined, { status } as AxiosResponse);

describe("a ban asked from the game", () => {
    const told = vi.spyOn(socketManager, "emitSendUserMessage");
    const sentOut = vi.spyOn(socketManager, "emitBan");

    beforeEach(() => {
        banUserByUuid.mockReset();
        told.mockReset().mockResolvedValue();
        sentOut.mockReset().mockResolvedValue();
    });

    const ban = () => socketManager.handleBanPlayerMessage(banner, { banUserUuid: "target", banUserName: "T" });

    it("tells the banner why Orbit refused it, and leaves the player in", async () => {
        banUserByUuid.mockRejectedValue(refused(403));
        await ban();
        expect(told).toHaveBeenCalledWith("banner", "You can only ban people whose role is below yours", "ban", room);
        expect(sentOut).not.toHaveBeenCalled();
    });

    it("says nothing of the kind when Orbit fails for another reason", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        banUserByUuid.mockRejectedValue(refused(500));
        await ban();
        expect(told).not.toHaveBeenCalled();
        expect(sentOut).not.toHaveBeenCalled();
    });

    it("sends the player out when Orbit accepts it", async () => {
        banUserByUuid.mockResolvedValue(true);
        await ban();
        expect(sentOut).toHaveBeenCalledWith("target", expect.any(String), "ban", room);
        expect(told).not.toHaveBeenCalled();
    });
});
