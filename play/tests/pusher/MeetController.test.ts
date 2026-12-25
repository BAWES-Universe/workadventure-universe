import type { AddressInfo } from "net";
import type { Server } from "http";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ SECRET_KEY: "test-secret", ADMIN_SOCKETS_TOKEN: "" }));

import { MeetController } from "../../src/pusher/controllers/MeetController";
import type { MeetMedia } from "../../src/pusher/services/Meet/MeetCalls";
import { MeetCalls } from "../../src/pusher/services/Meet/MeetCalls";
import { jwtTokenManager } from "../../src/pusher/services/JWTTokenManager";

const media: MeetMedia = {
    createRoom: () => Promise.resolve(),
    deleteRoom: () => Promise.resolve(),
    listIdentities: () => Promise.resolve([]),
    removeParticipant: () => Promise.resolve(),
    listRooms: () => Promise.resolve([]),
    pass: () => Promise.resolve({ url: "ws://media", token: "pass" }),
};

const member = jwtTokenManager.createAuthToken({ identifier: "omar@example.com", accessToken: "oidc" });
const otherMember = jwtTokenManager.createAuthToken({ identifier: "lina@example.com", accessToken: "oidc" });
const guestToken = jwtTokenManager.createAuthToken({ identifier: "f1b2-anonymous" });
const botToken = jwtTokenManager.createAuthToken({ identifier: "bot-1", accessToken: "x", tags: ["bot"] });

const servers: Server[] = [];
let base = "";
let without = "";

function listen(calls: MeetCalls | undefined): Promise<string> {
    const app = express();
    app.use(express.json());
    new MeetController(app, {
        calls,
        playerNameOf: (identifier) => (identifier === "omar@example.com" ? "Omar" : undefined),
    });
    return new Promise((resolve) => {
        const server = app.listen(0, () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
        servers.push(server);
    });
}

async function post(path: string, body: unknown, token?: string, root = base, forwardedFor?: string) {
    const response = await fetch(`${root}/meet-api/${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: token } : {}),
            ...(forwardedFor ? { "X-Forwarded-For": forwardedFor } : {}),
        },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
}

beforeAll(async () => {
    base = await listen(
        new MeetCalls(media, {
            lifetimeMs: 3600_000,
            maxPeople: 8,
            hostAwayMs: 60_000,
            maxNameLength: 32,
            maxDeclines: 2,
            maxWaitingPerIp: 2,
            knocksPerMinutePerIp: 4,
            knocksPerMinutePerLink: 100,
        })
    );
    without = await listen(undefined);
});

afterAll(() => {
    for (const server of servers) server.close();
});

describe("MeetController", () => {
    it("lets only a signed-in person who is in the game make a link", async () => {
        expect((await post("host/create", {})).status).toBe(401);
        expect((await post("host/create", {}, "not-a-token")).status).toBe(401);
        expect((await post("host/create", {}, guestToken)).status).toBe(403);
        expect((await post("host/create", {}, botToken)).status).toBe(403);
        expect(await post("host/create", {}, otherMember)).toMatchObject({
            status: 403,
            body: { error: "not_in_game" },
        });
        expect((await post("host/create", {}, member)).status).toBe(200);
    });

    it("carries a guest from the door into the call, on the host's word only", async () => {
        const { code } = (await post("host/create", {}, member)).body as { code: string };

        const link = await post("link", { code });
        expect(link.body).toEqual({ status: "live", hostName: "Omar" });
        expect(link.response.headers.get("cache-control")).toBe("no-store");

        const knock = await post("knock", { code, name: "Sara" });
        const secret = knock.body.secret as string;
        expect(knock.body.view).toMatchObject({ status: "waiting" });
        const door = await post("host/state", { code }, member);
        const [{ id }] = door.body.waiting as { id: string }[];

        // The guest cannot admit themself, and nor can another account
        expect((await post("host/admit", { code, guestId: id })).status).toBe(401);
        expect((await post("host/admit", { code, guestId: id }, guestToken)).status).toBe(403);
        expect((await post("host/admit", { code, guestId: id }, otherMember)).status).toBe(404);
        expect((await post("guest", { code, secret })).body).not.toHaveProperty("pass");

        expect((await post("host/admit", { code, guestId: id }, member)).status).toBe(200);
        expect((await post("guest", { code, secret })).body).toMatchObject({
            status: "in",
            pass: { token: "pass", url: "ws://media", epoch: 1 },
        });

        expect((await post("host/remove", { code, guestId: id }, member)).status).toBe(200);
        expect((await post("guest", { code, secret })).body).toMatchObject({ status: "ended" });

        expect((await post("host/end", { code }, member)).status).toBe(200);
        expect((await post("link", { code })).body).toEqual({ status: "ended", hostName: "Omar" });
    });

    it("refuses a body it does not expect, and tells nothing about a link it does not know", async () => {
        expect((await post("link", {})).status).toBe(400);
        expect((await post("guest", { code: "x", secret: 5 })).status).toBe(400);
        expect((await post("knock", { code: "x".repeat(65), name: "a" })).status).toBe(400);
        expect((await post("link", { code: "unknown" })).body).toEqual({ status: "ended" });
    });

    it("counts askers by the address our proxy saw, whatever they claim, and says when to come back", async () => {
        const { code } = (await post("host/create", {}, member)).body as { code: string };
        const knock = (claimed: string) =>
            post("knock", { code, name: "Sara" }, undefined, base, `${claimed}, 203.0.113.9`);

        // Two places per address at the door, four asks a minute
        expect((await knock("1.1.1.1")).body.view).toMatchObject({ status: "waiting" });
        expect((await knock("2.2.2.2")).body.view).toMatchObject({ status: "waiting" });
        expect((await knock("3.3.3.3")).body.view).toMatchObject({ status: "full" });
        await knock("4.4.4.4");
        const refused = await knock("5.5.5.5");
        expect(refused).toMatchObject({ status: 429, body: { error: "too_many" } });
        expect(refused.response.headers.get("retry-after")).toBe("60");

        expect((await post("host/decline-all", { code }, guestToken)).status).toBe(403);
        expect((await post("host/decline-all", { code }, member)).status).toBe(200);
        expect((await post("host/state", { code }, member)).body.waiting).toEqual([]);
        await post("host/end", { code }, member);
    });

    it("has no calls on a server with no media server", async () => {
        expect((await post("link", { code: "x" }, undefined, without)).status).toBe(404);
        expect((await post("host/create", {}, member, without)).status).toBe(404);
    });
});
