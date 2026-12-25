import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotApiService } from "./BotApiService";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

const ORBIT = "https://orbit.test";
const BOTS = "https://bots.test";
const SESSION = `orb_sess_v2_${"c".repeat(64)}`;
const SIGNED_IN = `header.${btoa(JSON.stringify({ accessToken: "access-1" }))}.signature`;

function service(jwt: string): BotApiService {
    const api = new BotApiService();
    api.initialize(jwt, ORBIT, "room-1", BOTS);
    vi.spyOn(
        api as unknown as { getAdminApiSessionToken: () => Promise<string> },
        "getAdminApiSessionToken"
    ).mockResolvedValue(SESSION);
    return api;
}

const ok = () =>
    new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
const refused = () => new Response(JSON.stringify({ error: "no" }), { status: 400 });

const sent = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string) as unknown;

describe("keeping the player's language in Orbit", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });
    afterEach(() => vi.restoreAllMocks());

    it("sends the game's language once, and again when the player changes it", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("en-US");
        await api.keepLanguage("ar-SA");
        expect(fetchMock.mock.calls[0][0]).toBe(`${ORBIT}/api/me/preferences`);
        expect(fetchMock.mock.calls[0][1]?.method).toBe("PUT");
        expect(fetchMock.mock.calls.map(sent)).toEqual([
            { key: "language", value: "ar-SA" },
            { key: "language", value: "en-US" },
            { key: "language", value: "ar-SA" },
        ]);
    });

    it("sends a change made while the one before was still on its way", async () => {
        let answer: (response: Response) => void = () => undefined;
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementationOnce(
                () =>
                    new Promise<Response>((resolve) => {
                        answer = resolve;
                    })
            )
            .mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        const first = api.keepLanguage("en-US");
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        await api.keepLanguage("ar-SA");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        answer(ok());
        await first;
        expect(fetchMock.mock.calls.map(sent)).toEqual([
            { key: "language", value: "en-US" },
            { key: "language", value: "ar-SA" },
        ]);
    });

    it("sends nothing for a guest", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok());
        await service("header.e30.signature").keepLanguage("ar-SA");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("never fails loudly when Orbit says no, three tries at most for a language", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(refused()));
        const api = service(SIGNED_IN);
        await expect(api.keepLanguage("ar-SA")).resolves.toBeUndefined();
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("ar-SA");
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("tells a new Orbit or account too", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        await api.keepLanguage("ar-SA");
        api.initialize(SIGNED_IN, "https://other-orbit.test", "room-1", BOTS);
        await api.keepLanguage("ar-SA");
        expect(fetchMock.mock.calls[1][0]).toBe("https://other-orbit.test/api/me/preferences");
    });
});
