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
            { key: "language", languageRevision: null, value: "ar-SA" },
            { key: "language", languageRevision: null, value: "en-US" },
            { key: "language", languageRevision: null, value: "ar-SA" },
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
            { key: "language", languageRevision: null, value: "en-US" },
            { key: "language", languageRevision: null, value: "ar-SA" },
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

    it("sends the old language again when the reply for the new one was lost", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        await api.keepLanguage("en-US");
        // Orbit may have stored it: only the reply is known to be lost
        fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")));
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("en-US");
        expect(fetchMock.mock.calls.map(sent)).toEqual([
            { key: "language", languageRevision: null, value: "en-US" },
            { key: "language", languageRevision: null, value: "ar-SA" },
            { key: "language", languageRevision: null, value: "en-US" },
        ]);
        // The lost send may still be on its way: the next ask sends the language once more, and then leaves it alone
        await api.keepLanguage("en-US");
        await api.keepLanguage("en-US");
        expect(fetchMock.mock.calls.slice(3).map(sent)).toEqual([
            { key: "language", languageRevision: null, value: "en-US" },
        ]);
    });

    it("sends a change back made while the send that lost its reply was on its way", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        await api.keepLanguage("en-US");
        let lose: (error: Error) => void = () => undefined;
        fetchMock.mockImplementationOnce(
            () =>
                new Promise<Response>((_resolve, reject) => {
                    lose = reject;
                })
        );
        const arabic = api.keepLanguage("ar-SA");
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        await api.keepLanguage("en-US");
        lose(new TypeError("Failed to fetch"));
        await arabic;
        expect(fetchMock.mock.calls.map(sent)).toEqual([
            { key: "language", languageRevision: null, value: "en-US" },
            { key: "language", languageRevision: null, value: "ar-SA" },
            { key: "language", languageRevision: null, value: "en-US" },
        ]);
    });

    it("tries again when the player picks a language whose three tries had failed", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        await api.keepLanguage("en-US");
        fetchMock.mockImplementation(() => Promise.resolve(refused()));
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("ar-SA");
        expect(fetchMock).toHaveBeenCalledTimes(4);
        fetchMock.mockImplementation(() => Promise.resolve(ok()));
        await api.keepLanguage("en-US");
        await api.keepLanguage("ar-SA");
        expect(fetchMock.mock.calls.slice(4).map(sent)).toEqual([
            { key: "language", languageRevision: null, value: "en-US" },
            { key: "language", languageRevision: null, value: "ar-SA" },
        ]);
    });

    it("keeps the last choice when a lost request reaches Orbit even later than the repeat", async () => {
        let stored: string | undefined;
        let revision: string | null = null;
        let late = () => ok();
        const save = (input: RequestInit | undefined) => {
            const body = JSON.parse(input?.body as string);
            if (body.languageRevision !== undefined && body.languageRevision !== revision) {
                return new Response(JSON.stringify({ error: "language_conflict", languageRevision: revision }), {
                    status: 409,
                });
            }
            revision = new Date(Date.parse(revision ?? "2026-01-01T00:00:00Z") + 1).toISOString();
            stored = body.value;
            return new Response(JSON.stringify({ value: stored, updatedAt: revision }));
        };
        const send = vi.spyOn(globalThis, "fetch").mockImplementation((_, input) => Promise.resolve(save(input)));
        const api = service(SIGNED_IN);
        await api.keepLanguage("en-US");
        send.mockImplementationOnce((_, input) => {
            late = () => save(input);
            return Promise.reject(new TypeError("Failed to fetch"));
        });
        await api.keepLanguage("ar-SA");
        await api.keepLanguage("fr-FR");
        await api.keepLanguage("fr-FR");
        late();
        expect(stored).toBe("fr-FR");
    });

    it("retries the latest choice on a conflict but never revives another tab's older language", async () => {
        const revision = "2026-01-01T00:00:00.000Z";
        const conflict = () =>
            new Response(JSON.stringify({ error: "language_conflict", languageRevision: revision }), { status: 409 });
        const send = vi
            .spyOn(globalThis, "fetch")
            .mockImplementationOnce(() => Promise.resolve(conflict()))
            .mockImplementation(() => Promise.resolve(ok()));
        const api = service(SIGNED_IN);
        try {
            localStorage.setItem("language", "ar-SA");
            await api.keepLanguage("ar-SA");
            expect(send).toHaveBeenCalledTimes(2);
            expect(sent(send.mock.calls[1])).toEqual({ key: "language", value: "ar-SA", languageRevision: revision });
            send.mockImplementationOnce(() => {
                localStorage.setItem("language", "fr-FR");
                return Promise.resolve(conflict());
            });
            localStorage.setItem("language", "en-US");
            await api.keepLanguage("en-US");
            await api.keepLanguage("en-US");
            expect(send).toHaveBeenCalledTimes(3);
        } finally {
            localStorage.removeItem("language");
        }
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
