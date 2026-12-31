import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as limits from "../../src/front/Artifacts/DailyPublishing/limits";
import { DailyPublishingController, NOTE_MAX, WHY_MAX } from "../../src/pusher/controllers/DailyPublishingController";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("axios", () => ({ default: { post }, isAxiosError: () => true }));
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("../../src/pusher/services/JWTTokenManager", () => ({
    jwtTokenManager: {
        verifyJWTToken: (token: string) =>
            token === "member" || token === "busy"
                ? { identifier: token === "busy" ? "busy" : "sara", accessToken: "signed-in" }
                : { identifier: "visitor" },
    },
}));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "https://orbit.example",
    ADMIN_API_TOKEN: "test-only",
}));

const app = express();
app.use(express.json());
new DailyPublishingController(app);
const server = createServer(app);
let base: string;
beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local port");
    base = `http://127.0.0.1:${address.port}/daily-publishing`;
});
afterAll(() => {
    server.close();
});
beforeEach(() => {
    post.mockReset();
});

const local = { timeZone: "Asia/Kuwait" };
const person = { signedIn: true, identifier: "sara" };
const date = "2026-12-15";
const quiz = {
    artifactId: "00000000-0000-4000-8000-000000000001",
    version: 1,
    title: "Quiz",
    kind: "app",
    makerName: "Brick",
};
const pin = { ...quiz, why: "Made the score easier to read" };

function request(action: string, body: object, token = "member") {
    return fetch(`${base}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: token },
        body: JSON.stringify(body),
    });
}

describe("Daily publishing game routes", () => {
    it("takes identity from the game token and returns the private day without caching it", async () => {
        const me = {
            userId: "sara",
            today: date,
            doneToday: true,
            days: [{ date, items: [quiz], note: "Private" }],
            teams: [{ id: "falcon", name: "Falcon Studio" }],
            pins: [pin],
            streak: 1,
            points: null,
            week: [date],
        };
        post.mockResolvedValue({ data: me });
        const response = await request("me", local);
        expect(post).toHaveBeenCalledWith(
            "https://orbit.example/api/daily-publishing/me",
            { ...local, person },
            expect.objectContaining({ headers: { Authorization: "test-only" }, maxRedirects: 0 })
        );
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(await response.json()).toEqual(me);
    });

    it("does not expose the private calendar to visitors, or let a member forge an identity or grant a day", async () => {
        expect((await request("me", local, "")).status).toBe(401);
        expect((await request("me", { ...local, doneToday: true })).status).toBe(400);
        expect((await request("recordPublish", local)).status).toBe(404);
        expect(post).not.toHaveBeenCalled();
    });

    it.each(["me", "note", "pin", "team"])(
        "requires a member and rejects a supplied identity on %s",
        async (action) => {
            expect((await request(action, local, "guest")).status).toBe(401);
            expect((await request(action, { ...local, person: { identifier: "someone-else" } })).status).toBe(400);
            expect(post).not.toHaveBeenCalled();
        }
    );

    it("only allows the date and text of an edit and preserves empty note text", async () => {
        const edit = { date, note: "" };
        post.mockResolvedValue({ data: edit });
        expect(await (await request("note", { ...local, ...edit })).json()).toEqual(edit);
        expect(post.mock.calls[0][1]).toEqual({ ...local, ...edit, person });
    });

    it("keeps the text of a note and a reason within the same sizes as the editor and Orbit", async () => {
        expect({ NOTE_MAX, WHY_MAX }).toEqual({ NOTE_MAX: limits.NOTE_MAX, WHY_MAX: limits.WHY_MAX });
        const edit = { ...local, artifactId: pin.artifactId, version: pin.version };
        expect((await request("note", { ...local, date, note: "x".repeat(NOTE_MAX + 1) })).status).toBe(400);
        expect((await request("pin", { ...edit, why: "y".repeat(WHY_MAX + 1) })).status).toBe(400);
        expect(post).not.toHaveBeenCalled();
        post.mockResolvedValue({ data: { date, note: "x".repeat(NOTE_MAX) } });
        expect((await request("note", { ...local, date, note: "x".repeat(NOTE_MAX) })).status).toBe(200);
        post.mockResolvedValue({ data: { pins: [pin] } });
        expect((await request("pin", { ...edit, why: "y".repeat(WHY_MAX) })).status).toBe(200);
    });

    it.each([pin.why, null])("sets or removes the pin for an exact version (%s)", async (why) => {
        const edit = { ...local, artifactId: pin.artifactId, version: pin.version, why };
        post.mockResolvedValue({ data: { pins: why ? [pin] : [] } });
        expect((await request("pin", edit)).status).toBe(200);
        expect(post).toHaveBeenLastCalledWith(
            "https://orbit.example/api/daily-publishing/pin",
            { ...edit, person },
            expect.any(Object)
        );
    });

    it("exposes only the public projection to guests", async () => {
        post.mockResolvedValue({ data: { pins: [{ ...pin, note: "private" }], days: [{ date }] } });
        expect(await (await request("profile", { userId: "sara" }, "guest")).json()).toEqual({ pins: [pin] });
        expect(post.mock.calls[0][1]).toEqual({ userId: "sara" });
    });

    it("drops notes from the team view and surfaces lost access without upstream details", async () => {
        const member = {
            id: "sara",
            name: "Sara",
            points: null,
            streak: 1,
            days: [{ date, note: "private", items: [{ ...quiz, teamCopyId: "copy" }] }],
        };
        post.mockResolvedValueOnce({ data: { teamId: "falcon", today: date, members: [member] } });
        const body = { ...local, teamId: "falcon" };
        const result = await (await request("team", body)).json();
        expect(result.members[0].days).toEqual([{ date, items: [{ ...quiz, teamCopyId: "copy" }] }]);
        expect(post.mock.calls[0][1]).toEqual({ ...body, person });
        post.mockRejectedValueOnce({ response: { status: 403, data: member } });
        const lost = await request("team", body);
        expect(lost.status).toBe(403);
        expect(await lost.json()).toEqual({ error: "refused" });
    });

    it("rejects malformed upstream data", async () => {
        post.mockResolvedValue({ data: { days: [{ note: "secret" }] } });
        const result = await request("me", local);
        expect(result.status).toBe(502);
        expect(await result.json()).toEqual({ error: "unavailable" });
    });

    it("stops one person after 120 calls a minute, over all five routes, and nobody else", async () => {
        post.mockResolvedValue({ data: { pins: [] } });
        const calls = [];
        for (let n = 0; n < 120; n++) calls.push(request("profile", { userId: "sara" }, "busy"));
        expect((await Promise.all(calls)).map((response) => response.status)).not.toContain(429);
        post.mockClear();
        const refused = await Promise.all(
            ["me", "team", "note", "pin", "profile"].map((action) => request(action, {}, "busy"))
        );
        expect(refused.map((response) => response.status)).toEqual([429, 429, 429, 429, 429]);
        expect(await refused[0].json()).toEqual({ error: "too_many_requests" });
        expect(post).not.toHaveBeenCalled();
        expect((await request("profile", { userId: "sara" })).status).toBe(200);
    });
});
