import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only the generated message types hang on these; the guest reply needs none of them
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

const REQUEST = {
    turnId: "turn-1",
    roomUrl: "/@/bawes/universe/hq",
    message: "Where's the coffee here?",
    history: [],
    saidNeedsAccount: false,
};

describe("BotApiService.guestBrickReply deadline (#1997)", () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers();
        sessionStorage.clear();
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    function service(): BotApiService {
        const api = new BotApiService();
        api.initialize(
            jwtWith({ identifier: "guest-uuid" }),
            "https://orbit.example.com",
            "https://play.example.com/@/u/w/r",
            "https://bots.example.com"
        );
        sessionStorage.setItem("orbit_admin_session_v2", SESSION);
        sessionStorage.setItem("orbit_admin_session_v2_expires", String(Date.now() + 60 * 60 * 1000));
        return api;
    }

    it("stops waiting for a call that never answers, so the room can show its note and take the next turn", async () => {
        // A fetch that only ends when it is aborted
        fetchMock.mockImplementation(
            (_url: string, init?: RequestInit) =>
                new Promise((_resolve, reject) => {
                    const onAbort = () => {
                        init?.signal?.removeEventListener("abort", onAbort);
                        reject(new DOMException("aborted", "AbortError"));
                    };
                    init?.signal?.addEventListener("abort", onAbort);
                })
        );
        const asking = service().guestBrickReply(REQUEST);
        const outcome = asking.then(
            () => "answered",
            () => "stopped"
        );
        await vi.advanceTimersByTimeAsync(140_000);
        await expect(outcome).resolves.toBe("stopped");
    });

    it("gives the answer when it comes in time", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ kind: "reply", text: "Second row.", needsAccount: false }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            })
        );
        await expect(service().guestBrickReply(REQUEST)).resolves.toEqual({
            kind: "reply",
            text: "Second row.",
            needsAccount: false,
        });
    });
});

describe("BotApiService.botServerCarriesParts (#1997)", () => {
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
            jwtWith({ identifier: "guest-uuid" }),
            "https://orbit.example.com",
            "https://play.example.com/@/u/w/r",
            "https://bots.example.com"
        );
        return api;
    }

    it("says no for a bot server from before, which has no such route, so the chat comes as one message", async () => {
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Not found" }), { status: 404 }));
        await expect(service().botServerCarriesParts()).resolves.toBe(false);
    });

    it("says yes when the bot server takes parts, and throws when it can't be asked", async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ carryParts: true }), { status: 200 }));
        await expect(service().botServerCarriesParts()).resolves.toBe(true);
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "down" }), { status: 503 }));
        await expect(service().botServerCarriesParts()).rejects.toThrow();
    });
});

describe("whether there is a Brick for guests to show a first screen for", () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        sessionStorage.clear();
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    function service(): BotApiService {
        const api = new BotApiService();
        api.initialize(
            jwtWith({ identifier: "guest-uuid" }),
            "https://orbit.example.com",
            "https://play.example.com/@/u/w/r",
            "https://bots.example.com"
        );
        sessionStorage.setItem("orbit_admin_session_v2", SESSION);
        sessionStorage.setItem("orbit_admin_session_v2_expires", String(Date.now() + 60 * 60 * 1000));
        return api;
    }
    const answers = (body: unknown, status = 200) =>
        fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

    it("is what the bot server says", async () => {
        answers({ available: false, files: false, notes: false });
        expect(await service().guestBrickAvailable()).toBe(false);
        answers({ available: true, files: true, notes: false });
        expect(await service().guestBrickAvailable()).toBe(true);
    });

    it("is yes for a bot server from before, which does not say", async () => {
        answers({ files: false, notes: false });
        expect(await service().guestBrickAvailable()).toBe(true);
    });

    it("is no when the server can't be asked", async () => {
        answers({ error: "down" }, 503);
        expect(await service().guestBrickAvailable()).toBe(false);
        fetchMock.mockRejectedValue(new Error("offline"));
        expect(await service().guestBrickAvailable()).toBe(false);
    });
});
