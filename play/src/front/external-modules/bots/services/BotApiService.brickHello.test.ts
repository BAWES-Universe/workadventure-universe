import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../admin-api/orbitAccessToken", () => ({ freshOrbitAccessToken: vi.fn(() => Promise.resolve(null)) }));
vi.mock("../../../Chat/Components/Room/Details/NearbySaved", () => ({ savedNearbyPage: vi.fn() }));
vi.mock("../../../Notification/Push/PushChat", () => ({ ChatPusherSchema: {} }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: vi.fn(() => null), setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

import { BotApiService } from "./BotApiService";

const SESSION = `orb_sess_v2_${"a".repeat(64)}`;

function jwtWith(payload: Record<string, unknown>): string {
    const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "");
    return `${encode({ alg: "none" })}.${encode(payload)}.sig`;
}

const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("BotApiService.saveBrickHello", () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        sessionStorage.clear();
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function service(): BotApiService {
        const api = new BotApiService();
        api.initialize(
            jwtWith({ identifier: "owner-uuid" }),
            "https://orbit.example.com",
            "https://play.example.com/@/u/w/r",
            "https://bots.example.com"
        );
        sessionStorage.setItem("orbit_admin_session_v2", SESSION);
        sessionStorage.setItem("orbit_admin_session_v2_expires", String(Date.now() + 60 * 60 * 1000));
        return api;
    }
    const save = () =>
        service().saveBrickHello("brick", "@me:chat.example.com", "!dm:chat.example.com", new AbortController().signal);

    it("reads the answers of the server", async () => {
        for (const status of ["saved", "existing", "wait"] as const) {
            fetchMock.mockResolvedValueOnce(reply(200, { status }));
            // eslint-disable-next-line no-await-in-loop
            await expect(save()).resolves.toBe(status);
        }
        fetchMock.mockResolvedValueOnce(reply(200, { status: "surprise" }));
        await expect(save()).resolves.toBe("unavailable");
    });

    it("keeps asking when the server says wait with a 503, so the bounded retry loop can run", async () => {
        fetchMock.mockResolvedValueOnce(reply(503, { status: "wait" }));
        await expect(save()).resolves.toBe("wait");
    });

    it("still fails on other refusals and on a 503 that does not say wait", async () => {
        fetchMock.mockResolvedValueOnce(reply(403, { status: "unavailable" }));
        await expect(save()).rejects.toMatchObject({ status: 403 });
        fetchMock.mockResolvedValueOnce(reply(503, { error: "down" }));
        await expect(save()).rejects.toMatchObject({ status: 503 });
    });
});
