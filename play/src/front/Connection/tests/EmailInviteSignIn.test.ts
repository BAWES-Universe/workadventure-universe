import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
        ENABLE_OPENID: "true",
    };
    return { anonymLogin: vi.fn(), me: vi.fn() };
});

vi.mock("../AxiosUtils", () => ({ axiosToPusher: { get: mocks.me }, axiosWithRetry: { post: mocks.anonymLogin } }));
vi.mock("../Capabilities", () => ({ hasCapability: () => true }));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: { setCharacterTextureIds: vi.fn(), setPlayerName: vi.fn(), setMatrixServerUrl: vi.fn() },
}));
vi.mock("../../Administration/AnalyticsClient", () => ({
    analyticsClient: { identifyUser: vi.fn(), forgetPerson: vi.fn(), loggedWithSso: vi.fn(), loggedWithToken: vi.fn() },
}));
vi.mock("../../Url/UrlManager", () => ({
    GameConnexionTypes: { room: "room", empty: "empty", login: "login", jwt: "jwt", register: "register" },
    urlManager: { getGameConnexionType: () => "room", getHashParameter: () => undefined },
}));
vi.mock("../../Network/ServiceWorker", () => ({ _ServiceWorker: class {} }));
vi.mock("../../Chat/Utils", () => ({ openChatRoom: vi.fn() }));
vi.mock("../../external-modules/admin-api/orbitAccessToken", () => ({ gameTokenToJoinWith: vi.fn() }));
vi.mock("../RoomConnection", () => ({ RoomConnection: class {} }));
vi.mock("../Room", () => ({
    Room: {
        createRoom: () => Promise.resolve({ key: "http://play.example.com/@/u/w/r", authenticationMandatory: false }),
    },
}));
vi.mock("../ConnectAttemptWatch", () => ({ watchConnectAttempt: vi.fn() }));
vi.mock("../../WebRtc/HtmlUtils", () => ({ HtmlUtils: { getElementByIdOrFail: () => ({ value: "" }) } }));

import { captureEmailInvite } from "../../Url/emailInvite";
import { connectionManager } from "../ConnectionManager";
import { localUserStore } from "../LocalUserStore";

const ROOM = "http://play.example.com/@/u/w/r";
const TOKEN = "q3Jr8vK1nB7yTzWm4cHs9dLp2aXe6fGu0oIiYyRrTt_";

describe("arriving from an invitation email", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        const authToken = `header.${window.btoa(JSON.stringify({ identifier: "guest-uuid" }))}.signature`;
        mocks.anonymLogin.mockResolvedValue({ data: { userUuid: "guest-uuid", email: null, authToken } });
        mocks.me.mockResolvedValue({
            data: {
                status: "ok",
                authToken,
                userUuid: "guest-uuid",
                email: null,
                isCharacterTexturesValid: true,
                isCompanionTextureValid: true,
            },
        });
        window.history.replaceState(null, "", `/@/u/w/r#emailInvite=${TOKEN}`);
        captureEmailInvite();
    });

    it("sends a guest to the sign-in page once, and lets them in as a guest if they come back", async () => {
        const first = await connectionManager.initGameConnexion();
        // Not a plain redirect: that would take the room out of the history, and Back could not return to it
        expect(first).toEqual({ nextScene: "optionalSignIn", signIn: expect.any(URL) });
        const { signIn } = first as { signIn: URL };
        expect(signIn.pathname).toBe("/login-screen");
        expect(signIn.searchParams.get("manuallyTriggered")).toBe("true");
        expect(window.location.hash).toBe("");
        // Backing out finds the same guest: their token is still there
        expect(localUserStore.getAuthToken()).not.toBeNull();

        const second = await connectionManager.initGameConnexion();
        expect(mocks.me).toHaveBeenCalledTimes(1);
        expect(second).toEqual({ nextScene: "gameScene", room: expect.objectContaining({ key: ROOM }) });
        expect(mocks.anonymLogin).toHaveBeenCalledTimes(1);
    });
});
