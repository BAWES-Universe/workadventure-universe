import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
    };
    return { anonymLogin: vi.fn() };
});

vi.mock("../AxiosUtils", () => ({
    axiosToPusher: {},
    axiosWithRetry: { post: mocks.anonymLogin },
}));
// Room selection needs no menus, overlay components or media devices.
vi.mock("../../Stores/MenuStore", () => ({ userIsConnected: { set: vi.fn() }, warningBannerStore: {} }));
vi.mock("../../Stores/ModalStore", () => ({ showLimitRoomModalStore: { set: vi.fn() } }));
vi.mock("../../Stores/GameStore", () => ({ limitMapStore: { set: vi.fn() } }));
vi.mock("../Capabilities", () => ({ hasCapability: () => true }));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: { setCharacterTextureIds: vi.fn(), setPlayerName: vi.fn() },
}));
vi.mock("../../Administration/AnalyticsClient", () => ({
    analyticsClient: { identifyUser: vi.fn(), forgetPerson: vi.fn() },
}));
// "/", which opens the last room
vi.mock("../../Url/UrlManager", () => ({
    GameConnexionTypes: { room: "room", empty: "empty", login: "login", jwt: "jwt", register: "register" },
    urlManager: { getGameConnexionType: () => "empty" },
}));
vi.mock("../../Network/ServiceWorker", () => ({ _ServiceWorker: class {} }));
vi.mock("../../Chat/Utils", () => ({ openChatRoom: vi.fn() }));
vi.mock("../../external-modules/admin-api/orbitAccessToken", () => ({ gameTokenToJoinWith: vi.fn() }));
vi.mock("../RoomConnection", () => ({ RoomConnection: class {} }));
vi.mock("../Room", () => ({
    Room: { createRoom: () => Promise.resolve({ authenticationMandatory: false, expireOn: undefined }) },
}));
vi.mock("../ConnectAttemptWatch", () => ({ watchConnectAttempt: vi.fn() }));
vi.mock("../../WebRtc/HtmlUtils", () => ({ HtmlUtils: { getElementByIdOrFail: () => ({ value: "" }) } }));

import { connectionManager } from "../ConnectionManager";
import { localUserStore } from "../LocalUserStore";

const ROOM = "http://play.example.com/_/global/maps.example.com/map.json";

describe("a chat link that opens the last room", () => {
    beforeEach(() => {
        localStorage.clear();
        const authToken = `header.${window.btoa(JSON.stringify({ identifier: "guest-uuid" }))}.signature`;
        mocks.anonymLogin.mockResolvedValue({ data: { userUuid: "guest-uuid", email: null, authToken } });
    });

    it.each([
        ["keeps the saved start point", "#meeting-room", "#meeting-room"],
        ["drops a chat saved with the room", "#chatRoomId=!a:b", ""],
    ])("%s", async (_name, saved, kept) => {
        vi.spyOn(localUserStore, "getLastRoomUrlCacheApi").mockResolvedValue(ROOM + saved);
        const save = vi.spyOn(localUserStore, "setLastRoomUrl").mockResolvedValue();

        await connectionManager.initGameConnexion(true);

        expect(save).toHaveBeenCalledWith(ROOM + kept);
    });
});
