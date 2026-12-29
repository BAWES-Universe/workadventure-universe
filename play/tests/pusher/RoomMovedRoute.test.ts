import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { moveRoomVariables } = vi.hoisted(() => ({ moveRoomVariables: vi.fn() }));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_TOKEN: "admin" }));
vi.mock("../../src/pusher/services/ApiClientRepository", () => ({
    apiClientRepository: { getClient: () => Promise.resolve({ moveRoomVariables }) },
}));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: {} }));
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));
vi.mock("../../src/pusher/services/RoomDetails", () => ({}));
vi.mock("../../src/pusher/services/QueryValidator", () => ({}));
vi.mock("../../src/pusher/services/ChatAccounts", () => ({
    ChatAccountJobs: class {},
    ChatAccounts: class {},
    NotTheirChatAccount: class {},
    chatJobRecords: () => ({}),
    storedFileLink: () => undefined,
}));

import { AdminController } from "../../src/pusher/controllers/AdminController";

describe("POST /room/moved", () => {
    let server: Server;
    let url: string;
    beforeEach(async () => {
        moveRoomVariables.mockReset().mockImplementation((_request, done: (error: Error | null) => void) => done(null));
        const app = express();
        app.use(express.json());
        new AdminController(app, 1024).routes();
        server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing server address");
        url = `http://127.0.0.1:${address.port}/room/moved`;
    });
    afterEach(() => {
        server.close();
    });

    const post = (body: object, token = "admin") =>
        fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", authorization: token },
            body: JSON.stringify(body),
        });
    const rooms = [{ from: "/@/u/w/r", to: "/@/u/w/studio" }];

    it("passes the renamed rooms and groups on, and answers once they are moved", async () => {
        expect((await post({ rooms })).status).toBe(200);
        expect(moveRoomVariables).toHaveBeenCalledWith({ rooms, groups: [] }, expect.any(Function));
    });

    it("says it failed when the values could not be moved", async () => {
        moveRoomVariables.mockImplementation((_request, done: (error: Error) => void) => done(new Error("down")));
        expect((await post({ rooms })).status).toBe(500);
    });

    it("takes no request without the admin token or without a room", async () => {
        expect((await post({ rooms }, "guess")).status).toBe(401);
        expect((await post({ rooms: [] })).status).toBe(400);
        expect(moveRoomVariables).not.toHaveBeenCalled();
    });
});
