/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

const socketManager = vi.hoisted(() => ({ tellFriendsChanged: vi.fn() }));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager }));
vi.mock("../../src/pusher/services/ApiClientRepository", () => ({ apiClientRepository: {} }));
vi.mock("../../src/pusher/services/QueryValidator", () => ({ validatePostQuery: vi.fn() }));
vi.mock("../../src/pusher/services/RoomDetails", () => ({ toRoomDetails: vi.fn() }));
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    FRONT_URL: "",
    MATRIX_API_URI: "",
    MATRIX_DOMAIN: "",
    PUSHER_URL: "",
    UPLOADER_URL: "",
}));
vi.mock("../../src/pusher/middlewares/AdminToken", () => ({ adminToken: vi.fn() }));
vi.mock("../../src/pusher/controllers/BaseHttpController", () => ({
    BaseHttpController: class {
        constructor(protected app: any) {
            (this as any).routes();
        }
    },
}));

import { AdminController } from "../../src/pusher/controllers/AdminController";
import { adminToken } from "../../src/pusher/middlewares/AdminToken";

describe("POST /friends/changed", () => {
    const routes = new Map<string, any[]>();
    const app = {
        get: vi.fn(),
        post: vi.fn((path: string, ...handlers: any[]) => routes.set(path, handlers)),
    };

    const call = (body: unknown) => {
        const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
        routes.get("/friends/changed")?.[1]({ body }, res);
        return res;
    };

    beforeEach(() => {
        socketManager.tellFriendsChanged.mockClear();
        expect(new AdminController(app as any, 0)).toBeDefined();
    });

    it("needs the admin token, and tells the players named", () => {
        expect(routes.get("/friends/changed")?.[0]).toEqual([adminToken]);
        expect(call({ userUuids: ["a", "b"] }).send).toHaveBeenCalledWith("ok");
        expect(socketManager.tellFriendsChanged).toHaveBeenCalledWith(["a", "b"]);
    });

    it("refuses anything that is not a short list of uuids", () => {
        for (const body of [undefined, {}, { userUuids: [] }, { userUuids: [1] }, { userUuids: Array(11).fill("a") }]) {
            expect(call(body).status).toHaveBeenCalledWith(400);
        }
        expect(socketManager.tellFriendsChanged).not.toHaveBeenCalled();
    });
});
