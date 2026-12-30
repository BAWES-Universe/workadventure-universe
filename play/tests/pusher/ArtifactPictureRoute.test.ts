import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { isUserInSpace, readPicture, verifyJWTToken } = vi.hoisted(() => ({
    isUserInSpace: vi.fn(),
    readPicture: vi.fn(),
    verifyJWTToken: vi.fn(),
}));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: { isUserInSpace } }));
vi.mock("../../src/pusher/services/JWTTokenManager", () => ({ jwtTokenManager: { verifyJWTToken } }));
vi.mock("../../src/pusher/services/ArtifactsService", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    artifactsService: { readPicture },
}));

import { ArtifactController } from "../../src/pusher/controllers/ArtifactController";

/** The picture of a page is kept from people who can't open the page by what the game's server says about who asks. */
describe("asking the game's server for a page's picture", () => {
    const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const BUBBLE = { kind: "nearby", ref: "#bubble-1" };
    let server: Server;
    let address: string;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        new ArtifactController(app);
        server = app.listen(0);
        await new Promise<void>((listening) => {
            server.once("listening", () => listening());
        });
        address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/artifacts/${ID}/versions/2/picture`;
    });

    afterAll(() => {
        server.close();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        verifyJWTToken.mockImplementation((token: string) => {
            if (token !== "alice") throw new Error("not a token of ours");
            return { identifier: "uuid-alice", accessToken: "signed-in" };
        });
        isUserInSpace.mockReturnValue(false);
        readPicture.mockResolvedValue({ createdAt: "2026-12-27T00:00:00.000Z", picture: null });
    });

    const ask = (token: string | undefined, body: unknown) =>
        fetch(address, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { Authorization: token } : {}) },
            body: JSON.stringify(body),
        });

    it("is refused without a game token, or with one that is not ours", async () => {
        expect((await ask(undefined, { chat: BUBBLE })).status).toBe(401);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect((await ask("forged", { chat: BUBBLE })).status).toBe(401);
        expect(readPicture).not.toHaveBeenCalled();
    });

    it("says who is asking from the token and the bubble they are in now, never from what the browser says", async () => {
        const claimed = {
            chat: BUBBLE,
            inChat: true,
            person: { signedIn: true, identifier: "uuid-owner" },
            viewer: { inChat: true, person: { identifier: "uuid-owner" } },
        };
        expect((await ask("alice", claimed)).status).toBe(200);
        expect(readPicture).toHaveBeenLastCalledWith(ID, 2, {
            person: { signedIn: true, identifier: "uuid-alice" },
            inChat: false,
            chat: BUBBLE,
        });
        expect(isUserInSpace).toHaveBeenLastCalledWith("uuid-alice", "#bubble-1");

        isUserInSpace.mockReturnValue(true);
        await ask("alice", { chat: BUBBLE });
        expect(readPicture.mock.lastCall?.[2]).toMatchObject({ inChat: true });
    });

    it("is never kept by the browser or anything between", async () => {
        const answer = await ask("alice", { chat: BUBBLE });
        expect(answer.headers.get("cache-control")).toBe("private, no-store");
        expect(await answer.json()).toEqual({ createdAt: "2026-12-27T00:00:00.000Z", picture: null });
    });
});
