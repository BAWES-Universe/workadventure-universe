import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
    };
    return { initGameConnexion: vi.fn(), download: vi.fn(), map: vi.fn() };
});

vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: { initGameConnexion: mocks.initGameConnexion },
}));
vi.mock("../GameScene", () => ({ GameScene: class {} }));
vi.mock("../../../Chat/Connection/Matrix/MatrixChatConnection", () => ({ MatrixChatConnection: class {} }));
vi.mock("../../../Chat/Connection/Matrix/MatrixClientWrapper", () => ({
    InvalidLoginTokenError: class extends Error {},
    MatrixClientWrapper: class {},
}));
vi.mock("../../../Chat/Stores/ChatStore", () => ({ initializeChatVisibilitySubscription: vi.fn() }));
vi.mock("../../../Chat/Stores/ProximitySessionStore", () => ({ keepOnlyProximityHistory: vi.fn() }));
vi.mock("../../Login/EnableCameraScene", () => ({ EnableCameraSceneName: "enableCameraScene" }));
vi.mock("../../Login/LoginScene", () => ({ LoginSceneName: "loginScene" }));
vi.mock("../../Login/SelectCharacterScene", () => ({ SelectCharacterSceneName: "selectCharacterScene" }));
vi.mock("../../Login/SelectCompanionScene", () => ({ SelectCompanionSceneName: "selectCompanionScene" }));
vi.mock("../../Login/EmptyScene", () => ({ EmptySceneName: "emptyScene" }));

import { localUserStore } from "../../../Connection/LocalUserStore";
import { userIsConnected } from "../../../Stores/MenuStore";
import { gameManager } from "../GameManager";

vi.mock("../../../Chat/Connection/Matrix/MatrixCrypto", () => ({ loadMatrixCrypto: mocks.download }));

describe("room entry and Matrix", () => {
    beforeEach(() => {
        gameManager.setMatrixServerUrl("https://matrix.example.test");
        mocks.initGameConnexion.mockResolvedValue({ room: { key: "fixture" }, nextScene: "gameScene" });
        gameManager.setPlayerName("Sample");
        vi.spyOn(localUserStore, "getPreferredAudioInputDevice").mockReturnValue("");
        vi.spyOn(localUserStore, "getPreferredVideoInputDevice").mockReturnValue("");
        vi.spyOn(gameManager, "loadMap").mockImplementation(mocks.map);
        mocks.download.mockResolvedValue(undefined);
    });
    afterEach(() => {
        userIsConnected.set(false);
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    it("never starts the encryption download for a guest, even with a Matrix server", async () => {
        userIsConnected.set(false);
        await expect(gameManager.init({} as Phaser.Scenes.ScenePlugin)).resolves.toBe("fixture");
        await gameManager.getChatConnection();
        expect(mocks.map).toHaveBeenCalledOnce();
        expect(mocks.download).not.toHaveBeenCalled();
    });

    it("starts the signed-in download before the map, without waiting for it", async () => {
        userIsConnected.set(true);
        mocks.download.mockImplementation(() => new Promise(() => {}));
        const entry = gameManager.init({} as Phaser.Scenes.ScenePlugin);
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.download).toHaveBeenCalledOnce();
        expect(mocks.download).toHaveBeenCalledBefore(mocks.map);
        await expect(entry).resolves.toBe("fixture");
    });

    it("still starts the room when the signed-in encryption download fails", async () => {
        userIsConnected.set(true);
        mocks.download.mockRejectedValue(new Error("Offline"));
        await expect(gameManager.init({} as Phaser.Scenes.ScenePlugin)).resolves.toBe("fixture");
        expect(mocks.download).toHaveBeenCalledOnce();
        expect(mocks.map).toHaveBeenCalledOnce();
    });
});
