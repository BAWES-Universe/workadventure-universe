import type * as AxiosModule from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { put, env } = vi.hoisted(() => ({ put: vi.fn(), env: { secret: undefined as string | undefined } }));

vi.mock("axios", async (importOriginal) => {
    const actual = await importOriginal<typeof AxiosModule>();
    return { ...actual, default: { ...actual.default, put } };
});
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_RETRY_DELAY: 0,
    ADMIN_API_TOKEN: "token",
    ADMIN_API_URL: "http://admin.test",
    OPID_PROFILE_SCREEN_PROVIDER: undefined,
    get CHAT_LINK_PROOF_SECRET() {
        return env.secret;
    },
}));
vi.mock("../../src/pusher/services/JWTTokenManager", () => ({ jwtTokenManager: {} }));
vi.mock("../../src/pusher/services/IceServersService", () => ({ iceServersService: {} }));

import { adminApi } from "../../src/pusher/services/AdminApi";
import { chatLinkProofHeaders, chatLinkProofWarning } from "../../src/pusher/services/ChatLinkProof";

// 32 characters, the shortest secret that counts
const SECRET = "ssssssss0123456789abcdefghijklmn";
const playUri = "http://play.workadventure.localhost/@/uni/world/room";

describe("chatLinkProofHeaders", () => {
    it("signs chat-link-v1, the identifier, the chat ID and the time with the secret, as agreed with the admin", () => {
        expect(chatLinkProofHeaders(SECRET, "user@example.test", "@alice:matrix.test", 1797727562_999)).toEqual({
            "X-Chat-Link-Issued-At": "1797727562",
            "X-Chat-Link-Signature": "0ca2b2ea9f770536f3841b3346a89aaa4dc3f54dce241feb50cf41c3985862db",
        });
    });

    it("signs nothing without a secret of at least 32 characters", () => {
        expect(chatLinkProofHeaders(undefined, "u", "@a:b", 1)).toEqual({});
        expect(chatLinkProofHeaders("", "u", "@a:b", 1)).toEqual({});
        expect(chatLinkProofHeaders(SECRET.slice(1), "u", "@a:b", 1)).toEqual({});
    });
});

describe("chatLinkProofWarning", () => {
    it("warns once at start-up when the admin is used and the secret is missing or too short, without saying the secret", () => {
        const unset = chatLinkProofWarning(undefined, "http://admin.test");
        expect(unset).toContain("CHAT_LINK_PROOF_SECRET");
        expect(unset).toContain("goal-answer delivery will wait");
        const short = chatLinkProofWarning("too-short-secret", "http://admin.test");
        expect(short).toContain("shorter than 32");
        expect(short).not.toContain("too-short-secret");
        expect(chatLinkProofWarning("", "http://admin.test")).toBeDefined();
    });

    it("stays quiet with a long enough secret, or when there is no admin to send it to", () => {
        expect(chatLinkProofWarning(SECRET, "http://admin.test")).toBeUndefined();
        expect(chatLinkProofWarning(undefined, undefined)).toBeUndefined();
        expect(chatLinkProofWarning("short", "")).toBeUndefined();
    });
});

describe("AdminApi.updateChatId", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(1797727567_000));
        put.mockResolvedValue({ data: { success: true, verified: true } });
    });
    afterEach(() => {
        vi.useRealTimers();
        env.secret = undefined;
    });

    it("sends the same request as before, plus the proof headers, when the shared secret is set", async () => {
        env.secret = SECRET;
        const identifier = "998ce839-3dea-4698-8b41-ebbdf7688ad9";
        await adminApi.updateChatId(identifier, "@alice:matrix.test", playUri);
        expect(put).toHaveBeenCalledWith(
            `http://admin.test/api/members/${identifier}/chatId`,
            { chatId: "@alice:matrix.test", userIdentifier: identifier, roomUrl: playUri },
            {
                headers: {
                    Authorization: "token",
                    "X-Chat-Link-Issued-At": "1797727567",
                    "X-Chat-Link-Signature": "e885429da568d019194fc17f3ea9d063f7ea9af3eee467f4ec150ef167179d99",
                },
            }
        );
    });

    it("signs the identifier as it is before it is URL-encoded", async () => {
        env.secret = SECRET;
        await adminApi.updateChatId("user+tag@example.test", "@alice:matrix.test", playUri);
        const [url, , config] = put.mock.calls[0];
        expect(url).toBe("http://admin.test/api/members/user%2Btag%40example.test/chatId");
        expect(config.headers).toEqual({
            Authorization: "token",
            ...chatLinkProofHeaders(SECRET, "user+tag@example.test", "@alice:matrix.test", 1797727567_000),
        });
        expect(config.headers["X-Chat-Link-Signature"]).not.toEqual(
            chatLinkProofHeaders(SECRET, "user%2Btag%40example.test", "@alice:matrix.test", 1797727567_000)[
                "X-Chat-Link-Signature"
            ]
        );
    });

    it.each([undefined, "", "too-short"])(
        "adds nothing when the secret is %j, and nothing else changes",
        async (secret: string | undefined) => {
            env.secret = secret;
            await adminApi.updateChatId("uuid-1", "@alice:matrix.test", playUri);
            expect(put.mock.calls[0][2]).toEqual({ headers: { Authorization: "token" } });
        }
    );

    it("builds a fresh time on every try, so a retry is never an old proof", async () => {
        env.secret = SECRET;
        await adminApi.updateChatId("uuid-1", "@alice:matrix.test", playUri);
        vi.setSystemTime(new Date(1797727567_000 + 5_000));
        await adminApi.updateChatId("uuid-1", "@alice:matrix.test", playUri);
        const [first, second] = put.mock.calls.map((call) => call[2].headers);
        expect(first["X-Chat-Link-Issued-At"]).toBe("1797727567");
        expect(second["X-Chat-Link-Issued-At"]).toBe("1797727572");
        expect(second["X-Chat-Link-Signature"]).not.toEqual(first["X-Chat-Link-Signature"]);
    });
});
