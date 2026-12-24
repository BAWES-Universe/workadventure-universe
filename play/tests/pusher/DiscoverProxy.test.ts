import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactController } from "../../src/pusher/controllers/ArtifactController";
import { REPORT_MAX, SEARCH_MAX } from "../../src/common/Discover";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("axios", () => ({ default: { post }, isAxiosError: () => true }));
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: {} }));
vi.mock("../../src/pusher/services/JWTTokenManager", () => ({
    jwtTokenManager: {
        verifyJWTToken: (token: string) =>
            token === "member" ? { identifier: "sara", accessToken: "signed-in" } : { identifier: "visitor" },
    },
}));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "https://orbit.example",
    ADMIN_API_TOKEN: "test-only",
}));

const app = express();
app.use(express.json());
new ArtifactController(app);
const server = createServer(app);
let base: string;
beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local port");
    base = `http://127.0.0.1:${address.port}/artifacts`;
});
afterAll(() => {
    server.close();
});
beforeEach(() => {
    post.mockReset();
});
const target = { kind: "artifact", subjectId: "00000000-0000-4000-8000-000000000001" };
const who = { person: { signedIn: true, identifier: "sara" }, inChat: false };
const guest = { person: { signedIn: false, identifier: "visitor" }, inChat: false };
const item = {
    ...target,
    version: 2,
    listingId: "a",
    listedAt: "2026-12-17T08:00:00.000Z",
    shelfId: null,
    artifactKind: "app",
    title: "Pixel Quiz",
    makerName: "Sara",
    makerHandle: null,
    brickName: null,
    starred: false,
};
const discover = {
    itemId: "a",
    on: true,
    state: "needs_changes",
    held: true,
    version: 2,
    reason: null,
    shelf: { chosen: null, source: null, maker: { state: "unanswered", shelfId: null }, auto: null, lock: null },
};
const config = expect.objectContaining({ headers: { Authorization: "test-only" }, maxRedirects: 0, timeout: 10_000 });
const report = { listingId: "a", reason: "scam", text: "Fake sign-in" };

function request(action: string, body: object, token = "member", headers: Record<string, string> = {}) {
    return fetch(`${base}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: token, ...headers },
        body: JSON.stringify(body),
    });
}

describe("Discover proxy", () => {
    it("accepts the signed game guest for public reads only and reuses the server's cursor", async () => {
        const after = { listingId: item.listingId, listedAt: item.listedAt };
        const body = { shelf: "new", search: "Quiz", after, format: "app" };
        post.mockResolvedValue({ data: { items: [{ ...item, privateId: "hidden" }], next: null } });
        const result = await request("discover/page", body, "guest");
        expect(result.status).toBe(200);
        expect(result.headers.get("cache-control")).toContain("no-store");
        expect(await result.json()).toEqual({ items: [item], next: null });
        expect(post).toHaveBeenCalledWith(
            "https://orbit.example/api/discover/page",
            { ...body, viewer: guest },
            config
        );
        post.mockResolvedValue({ data: { shelves: [] } });
        expect((await request("discover/shelves", {}, "guest")).status).toBe(200);
        post.mockResolvedValue({ data: { item, collections: [] } });
        expect(await (await request("discover/detail", target, "guest")).json()).toEqual({ item, collections: [] });
        expect((await request("discover/page", {}, "")).status).toBe(401);
    });

    it("passes a template's first thing to try on to the card", async () => {
        const template = { ...item, kind: "brick_template", artifactKind: null, firstThing: "Start a quiz round" };
        post.mockResolvedValue({ data: { items: [template], next: null } });
        const result = await request("discover/page", { shelf: "new" }, "guest");
        expect(await result.json()).toEqual({ items: [template], next: null });
    });

    it.each([
        ["discover/star", { ...target, starred: true }],
        ["discover/starred", {}],
        ["discover/report", report],
        ["discover/review", { itemId: "a" }],
        [`${target.subjectId}/discover`, { on: true }],
        [`${target.subjectId}/discover/status`, {}],
    ] as const)("requires a member and refuses browser-supplied identity on %s", async (path, body) => {
        expect((await request(path, body, "guest")).status).toBe(401);
        expect((await request(path, { ...body, viewer: who })).status).toBe(400);
        expect(post).not.toHaveBeenCalled();
    });

    it.each(["DNT", "Sec-GPC"])("tells Orbit about the %s opt-out when a copy is made", async (header) => {
        post.mockResolvedValue({
            data: {
                artifact: {
                    id: "00000000-0000-4000-8000-000000000002",
                    title: "Quiz",
                    version: 1,
                    kind: "app",
                    makerName: "Scout",
                    openScope: "chat",
                    chatKind: null,
                },
                you: { owner: true },
            },
        });
        const path = target.subjectId + "/copy";
        expect((await request(path, { version: 2 }, "member", { [header]: "1", Cookie: "omit" })).status).toBe(200);
        expect(post).toHaveBeenLastCalledWith(
            `https://orbit.example/api/artifacts/${path}`,
            { version: 2, viewer: who },
            expect.objectContaining({ headers: { Authorization: "test-only", [header]: "1" } })
        );
    });

    it("copies the selected version through Orbit with the signed-in viewer and returns no file or chat data", async () => {
        const path = target.subjectId + "/copy";
        const artifact = {
            id: "00000000-0000-4000-8000-000000000002",
            title: "Quiz",
            version: 1,
            kind: "app",
            makerName: "Scout",
            openScope: "chat",
            chatKind: null,
        };
        const body = { version: 2 };
        for (const invalid of [
            {},
            { version: 0 },
            { version: 1.5 },
            { ...body, viewer: who },
            { ...body, chat: { kind: "dm", ref: "room" } },
        ]) {
            // eslint-disable-next-line no-await-in-loop -- Check each refusal before the successful write.
            expect((await request(path, invalid)).status).toBe(400);
        }
        expect((await request(path, body, "guest")).status).toBe(401);
        expect(post).not.toHaveBeenCalled();
        post.mockResolvedValue({
            data: {
                artifact: { ...artifact, owner: { name: "Sara" } },
                you: { owner: true },
                version: { url: "private" },
            },
        });
        const response = await request(path, body);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(await response.json()).toEqual({ artifact, you: { owner: true } });
        expect(post).toHaveBeenCalledWith(
            "https://orbit.example/api/artifacts/" + path,
            { ...body, viewer: who },
            config
        );
        post.mockResolvedValue({ data: { artifact: { ...artifact, openScope: "link" }, you: { owner: true } } });
        expect((await request(path, body)).status).toBe(502);
    });

    it("only accepts fixed reasons, bounded notes, and no arbitrary facts", async () => {
        expect((await request("discover/report", { ...report, reason: "freeform" })).status).toBe(400);
        expect((await request("discover/report", { ...report, text: "q".repeat(REPORT_MAX + 1) })).status).toBe(400);
        expect((await request("discover/page", { search: "q".repeat(SEARCH_MAX + 1) })).status).toBe(400);
        expect((await request("discover/measure", { listingId: "a", action: "play" })).status).toBe(400);
        expect((await request("discover/measure", { listingId: "a", action: "open", title: "Quiz" })).status).toBe(400);
        expect(post).not.toHaveBeenCalled();
        post.mockResolvedValue({ data: { reported: true, caseNumber: "hidden", reporter: "private" } });
        expect(await (await request("discover/report", report)).json()).toEqual({ reported: true });
        expect(post).toHaveBeenCalledWith(
            "https://orbit.example/api/discover/report",
            { ...report, viewer: who },
            config
        );
        post.mockResolvedValue({ data: { ok: true } });
        expect((await request("discover/measure", { listingId: "a", action: "impression" }, "guest")).status).toBe(200);
    });

    it.each(["DNT", "Sec-GPC"])("passes only the %s opt-out to measurement and saving", async (header) => {
        const headers = { [header]: "1", "X-Test": "omit", Cookie: "omit" };
        post.mockResolvedValue({ data: { ok: true, starred: true } });
        for (const [path, body] of [
            ["discover/measure", { action: "open", listingId: "a" }],
            ["discover/star", { ...target, starred: true }],
        ] as const) {
            // eslint-disable-next-line no-await-in-loop -- Match each response to the most recent Orbit call.
            expect((await request(path, body, "member", headers)).status).toBe(200);
            expect(post).toHaveBeenLastCalledWith(
                expect.any(String),
                expect.any(Object),
                expect.objectContaining({
                    headers: { Authorization: "test-only", [header]: "1" },
                })
            );
        }
    });

    it("strips private case fields from held status and only forwards one item when asking for review", async () => {
        post.mockResolvedValue({ data: { discover: { ...discover, reporter: "hidden" }, text: "private" } });
        const result = await request(`${target.subjectId}/discover/status`, {});
        expect(await result.json()).toEqual({ discover });
        expect(post).toHaveBeenCalledWith(
            `https://orbit.example/api/artifacts/${target.subjectId}/discover/status`,
            { viewer: who },
            config
        );
        post.mockResolvedValue({ data: { requested: true, reporter: "hidden" } });
        expect(await (await request("discover/review", { itemId: "a" })).json()).toEqual({ requested: true });
        expect(post).toHaveBeenCalledWith(
            "https://orbit.example/api/discover/review",
            { itemId: "a", viewer: who },
            config
        );
        expect((await request("discover/review", { itemId: "a", text: "Something" })).status).toBe(400);
    });

    it("keeps Discover separate from access and preserves the owner's hourly-limit refusal", async () => {
        const path = `${target.subjectId}/discover`;
        expect((await request(path, { on: true, openScope: "public" })).status).toBe(400);
        expect((await request(path, {})).status).toBe(400);
        expect((await request(path, { shelf: "unknown" })).status).toBe(400);
        post.mockRejectedValueOnce({ response: { status: 429, data: { message: "private" } } });
        const refused = await request(path, { on: true });
        expect(refused.status).toBe(429);
        expect(await refused.json()).toEqual({ error: "refused" });
        post.mockResolvedValue({ data: { discover } });
        for (const change of [{ on: false }, { shelf: "none" }, { shelf: "auto" }, { shelf: target.subjectId }]) {
            // eslint-disable-next-line no-await-in-loop -- Match each response to the most recent Orbit call.
            expect((await request(path, change)).status).toBe(200);
            expect(post).toHaveBeenLastCalledWith(
                `https://orbit.example/api/artifacts/${path}`,
                { ...change, viewer: who },
                config
            );
        }
    });

    it("keeps refusals indistinguishable, drops malformed answers and never logs the query or reporter", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            post.mockRejectedValueOnce({ response: { status: 404, data: { title: "gone" } } });
            const refused = await request("discover/detail", { listingId: "a" });
            expect(refused.status).toBe(404);
            expect(await refused.json()).toEqual({ error: "refused" });
            post.mockResolvedValueOnce({ data: { items: [{ ...item, version: -3 }], next: null } });
            expect((await request("discover/page", {})).status).toBe(502);
            post.mockRejectedValue(new Error("secret private query"));
            expect(await (await request("discover/page", { search: "secret" })).json()).toEqual({
                error: "unavailable",
            });
            expect((await request("discover/report", report)).status).toBe(502);
            expect(log).not.toHaveBeenCalled();
        } finally {
            log.mockRestore();
        }
    });

    it("tells the game why a collection change was refused, and only the reasons it may be told", async () => {
        const body = { action: "publish", id: "one" };
        const answers = [
            ["not_listed", "not_listed"],
            ["changed", "changed"],
            ["full", "full"],
            ["too_many", "too_many"],
            ["not_found", "refused"],
            ["Private text", "refused"],
        ];
        for (const [sent, told] of answers) {
            post.mockRejectedValueOnce({ response: { status: 409, data: { error: sent } } });
            // eslint-disable-next-line no-await-in-loop -- One refusal at a time.
            const result = await request("collections", body);
            expect(result.status).toBe(409);
            // eslint-disable-next-line no-await-in-loop -- The answer of the request above.
            expect(await result.json()).toEqual({ error: told });
        }
    });
});
