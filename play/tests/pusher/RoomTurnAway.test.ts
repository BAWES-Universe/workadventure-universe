import type { AddressInfo } from "net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The pusher's environment is checked when its services are imported
const { getRooms, backError, emitTurnAway, emitRoomRule } = vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
    process.env.ADMIN_API_TOKEN = "secret";
    return {
        getRooms: vi.fn(),
        backError: vi.fn(),
        emitTurnAway: vi.fn().mockResolvedValue(undefined),
        emitRoomRule: vi.fn().mockResolvedValue(undefined),
    };
});

vi.mock("../../src/pusher/services/ApiClientRepository", () => ({
    apiClientRepository: {
        getAllClients: () =>
            Promise.resolve([
                {
                    getRooms: (
                        _request: unknown,
                        _metadata: unknown,
                        _options: unknown,
                        callback: (error: unknown, result: unknown) => void
                    ) => callback(backError() ?? null, { roomDescription: getRooms() }),
                },
            ]),
    },
}));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: { emitTurnAway, emitRoomRule } }));

const room = (roomId: string, peopleUuids: string[]) => ({
    roomId,
    nbUsers: peopleUuids.length,
    nbBots: 0,
    peopleNames: peopleUuids,
    peopleUuids,
    talkingUuids: [] as string[],
});

describe("turning people away from a room", () => {
    let base = "";
    let close: () => void;

    beforeAll(async () => {
        const { AdminController } = await import("../../src/pusher/controllers/AdminController");
        const app = express();
        app.use(express.json());
        new AdminController(app, 1024);
        const server = app.listen(0);
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        close = () => server.close();
    });
    afterAll(() => close());
    beforeEach(() => {
        getRooms.mockReturnValue([
            room("https://play.test/@/u/w/finance", ["ali", "sara"]),
            room("https://play.test/@/u/w/lobby", ["omar"]),
        ]);
        backError.mockReturnValue(undefined);
        emitTurnAway.mockClear();
    });

    const headers = { authorization: "secret", "content-type": "application/json" };

    const askWho = (roomUrls: string[]) =>
        fetch(`${base}/room/people`, { method: "POST", headers, body: JSON.stringify({ roomUrls }) });

    it("lists who is in each room asked about, matched by its path", async () => {
        const response = await askWho(["http://other.host/@/u/w/finance", "https://play.test/@/u/w/empty"]);
        expect(await response.json()).toEqual({
            people: { "http://other.host/@/u/w/finance": ["ali", "sara"], "https://play.test/@/u/w/empty": [] },
            talking: [],
        });
    });

    it("says who of those listed is in a talk, and no one from a room not asked about", async () => {
        getRooms.mockReturnValue([
            { ...room("https://play.test/@/u/w/finance", ["ali", "sara"]), talkingUuids: ["sara"] },
            { ...room("https://play.test/@/u/w/lobby", ["omar"]), talkingUuids: ["omar"] },
        ]);
        const response = await askWho(["https://play.test/@/u/w/finance"]);
        expect(await response.json()).toMatchObject({ talking: ["sara"] });
    });

    it("does not count a talk in another room against somebody idle in the room asked about", async () => {
        getRooms.mockReturnValue([
            room("https://play.test/@/u/w/finance", ["ali"]),
            { ...room("https://play.test/@/u/w/lobby", ["ali"]), talkingUuids: ["ali"] },
        ]);
        const response = await askWho(["https://play.test/@/u/w/finance"]);
        expect(await response.json()).toMatchObject({ talking: [] });
    });

    it("asks for the admin token", async () => {
        const response = await fetch(`${base}/room/people`, { method: "POST" });
        expect(response.status).toBe(401);
    });

    it("sends the named players to the screen given", async () => {
        const screen = { code: "MEMBERS_ONLY", title: "You can't stay in Finance", subtitle: "s", details: "d" };
        const response = await fetch(`${base}/room/turn-away`, {
            method: "POST",
            headers,
            body: JSON.stringify({ roomUrl: "https://play.test/@/u/w/finance", userUuids: ["sara"], screen }),
        });
        expect(response.status).toBe(200);
        expect(emitTurnAway).toHaveBeenCalledTimes(1);
        expect(emitTurnAway).toHaveBeenCalledWith(
            "sara",
            expect.objectContaining({ type: "error", ...screen }),
            "https://play.test/@/u/w/finance"
        );
    });

    it("says so when a back does not answer, instead of answering that nobody is there", async () => {
        backError.mockReturnValue(new Error("deadline"));
        const people = await askWho(["https://play.test/@/u/w/finance"]);
        expect(people.status).toBe(503);
        const screen = { code: "MEMBERS_ONLY", title: "t", subtitle: "s", details: "d" };
        const turnAway = await fetch(`${base}/room/turn-away`, {
            method: "POST",
            headers,
            body: JSON.stringify({ roomUrl: "https://play.test/@/u/w/finance", userUuids: ["sara"], screen }),
        });
        expect(turnAway.status).toBe(503);
        expect(emitTurnAway).not.toHaveBeenCalled();
    });

    it("says so when a player could not be sent out, after trying the others", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        emitTurnAway.mockRejectedValueOnce(new Error("back is gone"));
        const screen = { code: "MEMBERS_ONLY", title: "t", subtitle: "s", details: "d" };
        const response = await fetch(`${base}/room/turn-away`, {
            method: "POST",
            headers,
            body: JSON.stringify({ roomUrl: "https://play.test/@/u/w/finance", userUuids: ["ali", "sara"], screen }),
        });
        expect(response.status).toBe(503);
        expect(emitTurnAway).toHaveBeenCalledTimes(2);
    });

    it("has the back tell everybody in the room its new rule, with the admin token only", async () => {
        const body = JSON.stringify({
            roomUrl: "http://other.host/@/u/w/finance",
            openTo: "admin,finance",
            roomPrivate: true,
        });
        const refused = await fetch(`${base}/room/rule`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
        });
        expect(refused.status).toBe(401);
        const response = await fetch(`${base}/room/rule`, { method: "POST", headers, body });
        expect(response.status).toBe(200);
        expect(emitRoomRule).toHaveBeenCalledTimes(1);
        expect(emitRoomRule).toHaveBeenCalledWith("https://play.test/@/u/w/finance", "admin,finance", true);

        emitRoomRule.mockClear();
        const closed = JSON.stringify({ roomUrl: "https://play.test/@/u/w/finance", openTo: "", roomPrivate: true });
        await fetch(`${base}/room/rule`, { method: "POST", headers, body: closed });
        expect(emitRoomRule).toHaveBeenCalledWith("https://play.test/@/u/w/finance", "", true);

        emitRoomRule.mockClear();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        const unsaid = JSON.stringify({ roomUrl: "https://play.test/@/u/w/finance", openTo: "" });
        const unclear = await fetch(`${base}/room/rule`, { method: "POST", headers, body: unsaid });
        expect(unclear.status).toBe(400);
        expect(emitRoomRule).not.toHaveBeenCalled();
    });
});
