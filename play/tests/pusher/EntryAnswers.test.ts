import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Application, Request, Response } from "express";
import { JsonWebTokenError } from "jsonwebtoken";
import { errors as openIdErrors } from "openid-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthenticateController } from "../../src/pusher/controllers/AuthenticateController";
import { FrontController } from "../../src/pusher/controllers/FrontController";
import { renewedTokenMemo } from "../../src/pusher/services/RenewedTokenMemo";

const { verify, issue, check, renew, access, map, capabilities } = vi.hoisted(() => ({
    verify: vi.fn(),
    issue: vi.fn(),
    check: vi.fn(),
    renew: vi.fn(),
    access: vi.fn(),
    map: vi.fn(),
    capabilities: vi.fn(),
}));

vi.mock("../../src/pusher/services/JWTTokenManager", () => ({
    jwtTokenManager: { verifyJWTToken: verify, createAuthToken: issue },
}));
vi.mock("../../src/pusher/services/OpenIDClient", () => ({
    openIDClient: { checkTokenAuth: check, refreshAccessToken: renew },
}));
vi.mock("../../src/pusher/services/AdminService", () => ({
    adminService: { fetchMemberDataByUuid: access, fetchMapDetails: map, getCapabilities: capabilities },
}));
vi.mock("../../src/pusher/services/verifyDomain/VerifyDomainService", () => ({ VerifyDomainService: {} }));
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));
vi.mock("@workadventure/map-editor/src/MapFetcher", () => ({ mapFetcher: {} }));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "https://orbit.example.test",
    AUTOLOGIN_URL: undefined,
    FRONT_ENVIRONMENT_VARIABLES: { ENABLE_CHAT: true },
    GOOGLE_DRIVE_PICKER_CLIENT_ID: undefined,
    LOGROCKET_ID: undefined,
    MATRIX_PUBLIC_URI: "https://chat.example.test",
    VITE_URL: undefined,
}));

const room = "/@/fixture/team/space";
const uri = "https://play.example.test" + room;
const member = { identifier: "member", accessToken: "access", username: "Old name", locale: "en" };
const allowed = { status: "ok", userUuid: "test", isCharacterTexturesValid: true, isCompanionTextureValid: true };
const denied = { status: "error", type: "error", code: "MEMBERS_ONLY", title: "Members only" };
const details = {
    group: "team",
    primaryColor: "#987abc",
    metatags: { title: "A test room", cardImage: "/test.png" },
};

type Handler = (req: Request, res: Response) => Promise<void>;

function handlers() {
    const routes = new Map<string, Handler>();
    const app = {
        get: (path: string, handler: Handler) => routes.set(path, handler),
        post: vi.fn(),
        options: vi.fn(),
    } as unknown as Application;
    new AuthenticateController(app);
    // Use the checked-in page even when the developer has a production build in dist/.
    Object.assign(new FrontController(app), { indexFile: readFileSync("index.html", "utf8") });
    return async (url: string, query: Record<string, string> = {}) => {
        const req = {
            originalUrl: url,
            query,
            protocol: "https",
            method: "GET",
            get: () => "play.example.test",
            header: () => undefined,
        } as unknown as Request;
        const timing: string[] = [];
        const response = {
            statusCode: 200,
            body: "",
            cache: "",
            headersSent: false,
            append(name: string, value: string) {
                if (name === "Server-Timing") timing.push(value);
                if (this.headersSent) throw Error("Headers already sent");
                return this;
            },
            set(key: string, value: string) {
                if (key === "Cache-Control") this.cache = value;
                return this;
            },
            status(code: number) {
                this.statusCode = code;
                return this;
            },
            type() {
                return this;
            },
            json(data: unknown) {
                this.send(JSON.stringify(data));
            },
            send(data: string) {
                this.body = data;
                this.headersSent = true;
            },
            redirect(target: string) {
                this.status(302).send(target);
            },
        };
        const handler = routes.get(url.startsWith("/@/") ? "/@/{*splat}" : url.startsWith("/?") ? "/" : url);
        if (!handler) throw Error("Missing handler");
        await handler(req, response as unknown as Response);
        return { status: response.statusCode, body: response.body, cache: response.cache, timing };
    };
}

const me = { token: "session", playUri: uri };
const installed = "/?installRoom=" + encodeURIComponent(room);

beforeEach(() => {
    vi.resetAllMocks();
    renewedTokenMemo.clear();
    verify.mockReturnValue(member);
    check.mockResolvedValue({ username: "Provider" });
    map.mockResolvedValue(details);
    capabilities.mockResolvedValue({ "api/woka/list": "v1" });
    access.mockResolvedValue({ ...allowed, username: "Nora" });
});
afterEach(() => {
    vi.useRealTimers();
    renewedTokenMemo.clear();
});

describe("Entry answers", () => {
    // Serialized /me bytes, HTTP statuses and the SHA-256 of the complete rendered page, captured
    // before changing the handlers at #2264 d1d0c0219e3bbe6d7a516aed969b046b13f9bbc9.
    it.each([
        {
            name: "guest",
            token: { identifier: "guest" },
            result: allowed,
            status: 200,
            body: '{"authToken":"session","status":"ok","userUuid":"test","isCharacterTexturesValid":true,"isCompanionTextureValid":true,"matrixServerUrl":"https://chat.example.test"}',
        },
        {
            name: "member",
            token: { ...member, refreshToken: "refresh" },
            result: { ...allowed, username: "Nora" },
            status: 200,
            body: '{"username":"Nora","authToken":"session","locale":"en","matrixServerUrl":"https://chat.example.test","status":"ok","userUuid":"test","isCharacterTexturesValid":true,"isCompanionTextureValid":true,"usernameFromAccount":true}',
        },
        {
            name: "non-member",
            token: member,
            result: allowed,
            status: 200,
            body: '{"username":"Provider","authToken":"session","locale":"en","matrixServerUrl":"https://chat.example.test","status":"ok","userUuid":"test","isCharacterTexturesValid":true,"isCompanionTextureValid":true,"usernameFromAccount":false}',
        },
        {
            name: "banned",
            token: member,
            result: { ...denied, code: "BANNED", title: "Banned" },
            status: 200,
            body: '{"status":"error","type":"error","code":"BANNED","title":"Banned"}',
        },
        {
            name: "members-only",
            token: { identifier: "guest" },
            result: denied,
            status: 200,
            body: '{"status":"error","type":"error","code":"MEMBERS_ONLY","title":"Members only"}',
        },
        { name: "expired", token: member, result: allowed, status: 401, body: "Invalid token" },
    ])("matches #2264 on both responses for $name", async (example) => {
        const request = handlers();
        verify.mockReturnValue(example.token);
        if (example.name === "expired")
            check.mockRejectedValueOnce(new openIdErrors.OPError({ error: "invalid_token" }));
        access.mockResolvedValue(example.result);
        const auth = await request("/me", me);
        const page = await request(room);
        expect(auth.status).toBe(example.status);
        expect(auth.body).toBe(example.body);
        expect(page.status).toBe(200);
        expect(page.cache).toBe("no-cache");
        expect(page.body).toContain("<title>A test room</title>");
        expect(createHash("sha256").update(page.body).digest("hex")).toBe(
            "8063234ac607bdc269adefa79f8eecbf637c622c7651186108ace217f7ba6173"
        );
    });

    it("writes only closed-set step names and durations on the page and /me", async () => {
        const request = handlers();
        const page = await request(room);
        const auth = await request("/me", me);
        for (const step of [...page.timing, ...auth.timing]) {
            expect(step).toMatch(/^(?:script|metadata|redirect|token|identity|access);dur=\d+\.\d$/);
        }
        expect(page.timing.map((field) => field.split(";")[0]).sort()).toEqual(["metadata", "redirect", "script"]);
        expect(auth.timing.map((field) => field.split(";")[0])).toEqual(["token", "access", "identity"]);
    });

    it("checks a renewable token during handover and asks Orbit only with the verified renewal", async () => {
        const guest = "00000000-0000-4000-8000-000000000001";
        verify.mockReturnValueOnce({ ...member, refreshToken: "refresh" }).mockReturnValueOnce({ identifier: guest });
        check.mockRejectedValueOnce(new openIdErrors.OPError({ error: "invalid_token" }));
        renew.mockResolvedValue({ access_token: "new" });
        issue.mockReturnValue("updated");
        const auth = await handlers()("/me", { ...me, guestToken: "previous" });
        expect(check.mock.invocationCallOrder[0]).toBeLessThan(verify.mock.invocationCallOrder[1]);
        expect(check.mock.calls).toEqual([["access"], ["new"]]);
        expect(check.mock.invocationCallOrder[1]).toBeLessThan(access.mock.invocationCallOrder[0]);
        expect(access).toHaveBeenCalledTimes(1);
        expect(access.mock.calls[0][1]).toBe("new");
        expect(access.mock.calls[0].slice(10)).toEqual([guest, false]);
        expect(JSON.parse(auth.body).authToken).toBe("updated");
        expect(auth.timing.map((value) => value.split(";")[0])).toEqual(["token", "identity", "renewal", "access"]);
    });

    it("does not start the provider for a refused session without a refresh token", async () => {
        access.mockResolvedValue(denied);
        const auth = await handlers()("/me", me);
        expect(auth.body).toBe(JSON.stringify(denied));
        expect(check).not.toHaveBeenCalled();
        expect(renew).not.toHaveBeenCalled();
    });

    it("rejects a bad game token before either remote step", async () => {
        verify.mockImplementation(() => {
            throw new JsonWebTokenError("expired");
        });
        const auth = await handlers()("/me", me);
        expect(auth.status).toBe(401);
        expect(auth.body).toBe("Invalid token");
        expect(auth.timing).toEqual([expect.stringMatching(/^token;dur=\d+\.\d$/)]);
        expect(check).not.toHaveBeenCalled();
        expect(access).not.toHaveBeenCalled();
    });

    it("keeps metadata and palette on one map read after a failed redirect lookup", async () => {
        map.mockRejectedValueOnce(new Error("lookup failed"));
        const page = await handlers()(room);
        expect(map).toHaveBeenCalledTimes(2);
        expect(page.body).toContain("<title>A test room</title>");
        expect(page.body).toContain("--secondary-");
    });

    it("reads an installed room once without redirecting", async () => {
        const page = await handlers()(installed);
        expect(map.mock.calls).toEqual([[uri]]);
        expect(page.body).toContain("<title>A test room</title>");
        expect(page.body).toContain("--secondary-");
    });

    it("answers redirects before script preparation and never appends a header afterwards", async () => {
        let finish!: () => void;
        capabilities.mockReturnValue(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        map.mockResolvedValue({ redirectUrl: uri });
        const page = await handlers()(room);
        expect(page.status).toBe(302);
        expect(page.body).toBe(uri);
        expect(map).toHaveBeenCalledTimes(1);
        finish();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(page.timing).toEqual([expect.stringMatching(/^redirect;dur=\d+\.\d$/)]);
    });

    it("keeps the access-key answer even if script preparation fails", async () => {
        capabilities.mockRejectedValueOnce(new Error("unavailable"));
        const request = handlers();
        const page = await request(room, { access_key: "example" });
        expect(page.status).toBe(400);
        expect(page.body).toBe("AUTOLOGIN_URL is not configured.");
        expect((await request(room)).body).toContain("<title>A test room</title>");
    });

    it("keeps one map read per page and shares only the script on warm requests", async () => {
        vi.useFakeTimers();
        const request = handlers();
        map.mockImplementation(
            () =>
                new Promise<typeof details>((resolve) => {
                    setTimeout(() => resolve(details), 60);
                })
        );
        async function measure() {
            const start = Date.now();
            const answer = request(room);
            await vi.runAllTimersAsync();
            expect((await answer).body).toContain("<title>A test room</title>");
            return Date.now() - start;
        }
        expect([await measure(), await measure(), await measure()]).toEqual([60, 60, 60]);
        expect(capabilities).toHaveBeenCalledTimes(1);
        expect(map).toHaveBeenCalledTimes(3);
    });

    // Synthetic delay per dependency: the same 60 ms RTT as DevTools Fast 4G. Measure a fresh controller,
    // with both capabilities and the map still outstanding. No sockets or clocks outside this test.
    it.each([room, installed, "/me"])("measures the critical path of %s in virtual milliseconds", async (path) => {
        vi.useFakeTimers();
        const delayed =
            <T>(value: T) =>
            () =>
                new Promise<T>((resolve) => {
                    setTimeout(() => resolve(value), 60);
                });
        map.mockImplementation(delayed(details));
        capabilities.mockImplementation(delayed({}));
        check.mockImplementation(delayed({}));
        access.mockImplementation(delayed(allowed));
        async function measure() {
            const request = handlers();
            const start = Date.now();
            const answer = request(path, path === "/me" ? me : {});
            await vi.runAllTimersAsync();
            expect((await answer).status).toBe(200);
            return Date.now() - start;
        }
        // Room access and provider checks have an ordering dependency. The front can overlap both waits.
        const expected = path === "/me" ? 120 : 60;
        expect([await measure(), await measure(), await measure()]).toEqual([expected, expected, expected]);
    });
});
