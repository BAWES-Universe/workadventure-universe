import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
        MAX_USERNAME_LENGTH: 25,
    };
    return { me: vi.fn(), post: vi.fn(), forgetMyApps: vi.fn() };
});

vi.mock("../AxiosUtils", () => ({ axiosToPusher: { get: mocks.me }, axiosWithRetry: { post: mocks.post } }));
vi.mock("../Capabilities", () => ({ hasCapability: () => false }));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: {
        setPlayerName: vi.fn(),
        setCharacterTextureIds: vi.fn(),
        setMatrixServerUrl: vi.fn(),
        setVisitCardUrl: vi.fn(),
        logout: vi.fn(() => Promise.resolve()),
    },
}));
vi.mock("../../Administration/AnalyticsClient", () => ({
    analyticsClient: { identifyUser: vi.fn(), forgetPerson: vi.fn(), loggedWithToken: vi.fn(), loggedWithSso: vi.fn() },
}));
vi.mock("../../Network/ServiceWorker", () => ({ _ServiceWorker: class {} }));
vi.mock("../../Chat/Utils", () => ({ openChatRoom: vi.fn() }));
vi.mock("../../external-modules/admin-api/orbitAccessToken", () => ({ gameTokenToJoinWith: vi.fn() }));
vi.mock("../RoomConnection", () => ({ RoomConnection: class {} }));
vi.mock("../ConnectAttemptWatch", () => ({ watchConnectAttempt: vi.fn() }));
vi.mock("../../Notification/Push/PushDevice", () => ({ forgetThisDeviceOnSignOut: () => Promise.resolve() }));
vi.mock("../../Chat/Bricks/Apps/AppsStore", () => ({ forgetMyApps: mocks.forgetMyApps }));

import { connectionManager } from "../ConnectionManager";

const token = `header.${window.btoa(JSON.stringify({ identifier: "uuid-me", accessToken: "access" }))}.signature`;
const me = (userUuid: string) => ({
    data: { status: "ok", authToken: token, userUuid, isCharacterTexturesValid: true, isCompanionTextureValid: true },
});

const manager = connectionManager as unknown as {
    _currentRoom: unknown;
    checkAuthUserConnexion(token: string): Promise<unknown>;
};
async function signedInAs(userUuid: string) {
    manager._currentRoom = { key: "http://play.example.com/@/u/w/r" };
    mocks.me.mockResolvedValue(me(userUuid));
    await manager.checkAuthUserConnexion(token);
}

// The person's Apps (their account addresses among them) are kept in memory for the Apps page and the Brick's cards
describe("the Apps read for one person", () => {
    beforeEach(() => mocks.forgetMyApps.mockClear());

    it("are forgotten when another person is signed in, not when the same one reconnects", async () => {
        await signedInAs("uuid-sara");
        mocks.forgetMyApps.mockClear();
        await signedInAs("uuid-sara");
        expect(mocks.forgetMyApps).not.toHaveBeenCalled();
        await signedInAs("uuid-omar");
        expect(mocks.forgetMyApps).toHaveBeenCalledTimes(1);
    });

    it("are forgotten when a guest takes over", async () => {
        await signedInAs("uuid-sara");
        mocks.forgetMyApps.mockClear();
        mocks.post.mockResolvedValue({ data: { userUuid: "guest", authToken: token } });
        await connectionManager.anonymousLogin(true);
        expect(mocks.forgetMyApps).toHaveBeenCalled();
        // And the same person signing in again reads their own anew
        mocks.forgetMyApps.mockClear();
        await signedInAs("uuid-sara");
        expect(mocks.forgetMyApps).toHaveBeenCalled();
    });

    it("are forgotten on sign-out", () => {
        connectionManager.logout();
        expect(mocks.forgetMyApps).toHaveBeenCalled();
    });
});
