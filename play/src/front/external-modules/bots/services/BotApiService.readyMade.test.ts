import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotApiService } from "./BotApiService";
import { noteSignInStarted } from "./signInReturn";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

const SESSION = `orb_sess_v2_${"c".repeat(64)}`;
const SIGNED_IN = `header.${btoa(JSON.stringify({ accessToken: "access-1" }))}.signature`;

function service(): BotApiService {
    const api = new BotApiService();
    api.initialize(SIGNED_IN, "https://orbit.test", "room-1", "https://bots.test");
    vi.spyOn(
        api as unknown as { getAdminApiSessionToken: () => Promise<string> },
        "getAdminApiSessionToken"
    ).mockResolvedValue(SESSION);
    return api;
}

const answer = (status: number, body: unknown = { error: "no" }) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("the lists Orbit may not have yet (#2001)", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });
    afterEach(() => vi.restoreAllMocks());

    it("reads a 404 from the ready-made apps as an empty list, and any other failure as a failure", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(answer(404)));
        await expect(service().getReadyMadeApps()).resolves.toEqual({ apps: [] });
        fetchMock.mockImplementation(() => Promise.resolve(answer(500)));
        await expect(service().getReadyMadeApps()).rejects.toMatchObject({ status: 500 });
    });

    it("reads a 404 from the Instant Apps as an empty list, and any other failure as a failure", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(answer(404)));
        await expect(service().getInstantApps()).resolves.toEqual({ apps: [] });
        fetchMock.mockImplementation(() => Promise.resolve(answer(503)));
        await expect(service().getInstantApps()).rejects.toMatchObject({ status: 503 });
    });
});

describe("Orbit's refusals in plain words", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });
    afterEach(() => vi.restoreAllMocks());

    it("keeps the message for the person and reads the word in `error` as the code when there is no `code`", async () => {
        vi.spyOn(globalThis, "fetch").mockImplementation(() =>
            Promise.resolve(
                answer(400, {
                    error: "not_an_mcp_server",
                    message: "This address answered, but it isn't an MCP server.",
                })
            )
        );
        await expect(
            service().addMyApp({ name: "X", serverUrl: "https://x.example", authType: "none" })
        ).rejects.toMatchObject({
            status: 400,
            code: "not_an_mcp_server",
            message: "This address answered, but it isn't an MCP server.",
        });
    });

    it("lets a `code` win over `error`, and does not take a sentence in `error` for a code", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(() => Promise.resolve(answer(409, { error: "other", code: "changed" })));
        await expect(
            service().addMyApp({ name: "X", serverUrl: "https://x.example", authType: "none" })
        ).rejects.toMatchObject({ code: "changed" });
        fetchMock.mockImplementation(() => Promise.resolve(answer(400, { error: "Invalid input data" })));
        const refused = await service()
            .addMyApp({ name: "X", serverUrl: "https://x.example", authType: "none" })
            .catch((error: unknown) => error as { message: string; code?: string });
        expect(refused).toMatchObject({ message: "Invalid input data" });
        expect((refused as { code?: string }).code).toBeUndefined();
    });
});

describe("finishing a sign-in a window came back with, through the game's own requests", () => {
    class Channel {
        static all: Channel[] = [];
        onmessage: ((event: MessageEvent) => void) | null = null;
        postMessage = vi.fn();
        close = vi.fn();
        constructor() {
            Channel.all.push(this);
        }
        hear(data: unknown) {
            this.onmessage?.({ data } as MessageEvent);
        }
    }

    beforeEach(() => {
        sessionStorage.clear();
        localStorage.clear();
        noteSignInStarted();
        noteSignInStarted("https://app.test/authorize?state=s");
        vi.restoreAllMocks();
        vi.stubGlobal("BroadcastChannel", Channel);
        Channel.all = [];
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    /** Hands the page what a window came back with and returns how it said that ended. */
    async function handOver(back: object, session: () => Promise<string | null>) {
        const api = service();
        vi.spyOn(
            api as unknown as { getAdminApiSessionToken: () => Promise<string | null> },
            "getAdminApiSessionToken"
        ).mockImplementation(session);
        const channel = Channel.all.at(-1) as Channel;
        channel.hear({ type: "universe-sign-in-waiting", id: "w" });
        const { page } = channel.postMessage.mock.calls.at(-1)?.[0] as { page: string };
        channel.hear({ type: "universe-sign-in-return", id: "w", page, ...back });
        await vi.waitFor(() =>
            expect(channel.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({ type: "universe-sign-in-finished" })
        );
        return channel.postMessage.mock.calls.at(-1)?.[0] as { ok: boolean; again: boolean };
    }

    it("lets another page try when nothing was sent, and not when the request may have arrived", async () => {
        const send = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.reject(new TypeError("lost")));
        for (const back of [{ sessionUri: "urn:1" }, { state: "s", code: "c" }]) {
            // The saved session ran out and could not be renewed
            // eslint-disable-next-line no-await-in-loop
            expect(await handOver(back, () => Promise.resolve(null))).toMatchObject({ ok: false, again: true });
            expect(send).not.toHaveBeenCalled();
        }
        expect(await handOver({ sessionUri: "urn:1" }, () => Promise.resolve(SESSION))).toMatchObject({
            ok: false,
            again: false,
        });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("finishes the sign-in it started itself, and no other", async () => {
        localStorage.clear();
        const answers = () =>
            Promise.resolve(
                new Response(JSON.stringify({ authorizeUrl: "https://app.test/authorize?state=started" }), {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                })
            );
        const send = vi.spyOn(globalThis, "fetch").mockImplementation(answers);
        const session = () => Promise.resolve(SESSION);
        const api = service();
        vi.spyOn(
            api as unknown as { getAdminApiSessionToken: () => Promise<string | null> },
            "getAdminApiSessionToken"
        ).mockImplementation(session);
        await api.startOAuth("bot-1", "server-1", "https://play.test/oauth-popup-callback.html");
        await api.startAppSignIn("app-1", "https://play.test/oauth-popup-callback.html", "https://orbit.test/cb");
        send.mockClear();
        expect(await handOver({ state: "not-started", code: "c" }, session)).toMatchObject({ ok: false, again: false });
        expect(send).not.toHaveBeenCalled();
        expect(await handOver({ state: "started", code: "c" }, session)).toMatchObject({ ok: true });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("sends a ready-made app's sign-in only while signed in as the account that started it", async () => {
        localStorage.clear();
        const jwt = (identifier: string) => `header.${btoa(JSON.stringify({ identifier, accessToken: identifier }))}.x`;
        const send = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(answer(200, {})));
        const api = new BotApiService();
        const signIn = (identifier: string) => {
            api.initialize(jwt(identifier), "https://orbit.test", "room-1", "https://bots.test");
            vi.spyOn(
                api as unknown as { getAdminApiSessionToken: () => Promise<string> },
                "getAdminApiSessionToken"
            ).mockResolvedValue(SESSION);
        };
        signIn("anna@example.test");
        await api.connectReadyMadeApp("mail", "https://play.test/oauth-popup-callback.html");
        send.mockClear();
        const channel = Channel.all.at(-1) as Channel;
        const handed = (id: string) => {
            channel.hear({ type: "universe-sign-in-waiting", id });
            const { page } = channel.postMessage.mock.calls.at(-1)?.[0] as { page: string };
            channel.hear({ type: "universe-sign-in-return", id, page, sessionUri: "urn:1" });
        };
        // The browser was moved to another account before the sign-in came back
        signIn("someone-else@example.test");
        handed("first");
        expect(send).not.toHaveBeenCalled();
        signIn("anna@example.test");
        handed("second");
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    });

    it("notes a start for the account that asked, though the game moved on before the answer came", async () => {
        localStorage.clear();
        const jwt = (identifier: string) => `header.${btoa(JSON.stringify({ identifier, accessToken: identifier }))}.x`;
        const api = new BotApiService();
        const signIn = (identifier: string) =>
            api.initialize(jwt(identifier), "https://orbit.test", "room-1", "https://bots.test");
        signIn("anna@example.test");
        vi.spyOn(
            api as unknown as { getAdminApiSessionToken: () => Promise<string> },
            "getAdminApiSessionToken"
        ).mockResolvedValue(SESSION);
        vi.spyOn(globalThis, "fetch").mockImplementation(() => {
            signIn("someone-else@example.test");
            return Promise.resolve(answer(200, { authorizeUrl: "https://app.test/authorize?state=s" }));
        });
        await api.startOAuth("bot-1", "server-1", "https://play.test/oauth-popup-callback.html");
        const kept = Array.from({ length: localStorage.length }, (_, index) =>
            localStorage.getItem(localStorage.key(index) as string)
        ).join();
        expect(kept).toContain("anna@example.test");
        expect(kept).not.toContain("someone-else@example.test");
    });
});
