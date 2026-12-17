import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { MatrixClient } from "matrix-js-sdk";
import { FRIENDS_RETRY_DELAYS_MS } from "../../../Stores/FriendsStore";
import { MatrixChatConnection } from "../MatrixChatConnection";
import type * as MatrixCrypto from "../MatrixCrypto";
import type { MatrixSecurity } from "../MatrixSecurity";

let cryptoModule: typeof MatrixCrypto;
vi.mock("../MatrixCrypto", () => ({ waitForMatrixCrypto: () => cryptoModule.waitForMatrixCrypto() }));
const download = vi.hoisted(() => vi.fn());
vi.mock("../downloadMatrixCrypto", () => ({ downloadMatrixCrypto: download }));
vi.mock("../MatrixChatRoom", () => ({ MatrixChatRoom: vi.fn() }));
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Enum/EnvironmentVariable.ts", () => ({ MATRIX_ADMIN_USER: "admin", MATRIX_DOMAIN: "domain" }));
vi.mock("../../../Stores/ChatStore.ts", () => ({ selectedRoomStore: writable(undefined) }));

async function fixture() {
    cryptoModule = await vi.importActual("../MatrixCrypto");
    const { initRustCrypto, loadMatrixCrypto } = cryptoModule;
    const client = {
        on: vi.fn(),
        store: { startup: vi.fn() },
        initRustCrypto: vi.fn(() => initRustCrypto({} as Parameters<typeof initRustCrypto>[0])),
        clearStores: vi.fn(),
        startClient: vi.fn(),
        isInitialSyncComplete: () => true,
        getVisibleRooms: () => [],
        isGuest: () => false,
        logout: vi.fn(),
    };
    const connection = new MatrixChatConnection(
        Promise.resolve(client as unknown as MatrixClient),
        { subscribe: vi.fn() },
        {
            updateMatrixClientStore: vi.fn(),
            isEncryptionRequiredAndNotSet: writable(false),
        } as unknown as MatrixSecurity
    );
    return { connection, client, loadMatrixCrypto };
}

describe("Matrix crypto download", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetModules();
        download.mockReset();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("settles offline on failure, leaves the stores alone, then recovers without duplicate listeners", async () => {
        const { connection, client, loadMatrixCrypto } = await fixture();
        const initRustCrypto = vi.fn();
        download
            .mockRejectedValueOnce(new Error("Offline"))
            .mockRejectedValueOnce(new Error("Offline"))
            .mockResolvedValue({ initRustCrypto });
        await expect(loadMatrixCrypto()).rejects.toThrow("Offline");
        await expect(connection.init()).resolves.toBeUndefined();
        expect(get(connection.connectionStatus)).toBe("OFFLINE");
        expect(download).toHaveBeenCalledOnce();
        expect(client.clearStores).not.toHaveBeenCalled();
        expect(client.initRustCrypto).not.toHaveBeenCalled();
        expect(client.startClient).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(FRIENDS_RETRY_DELAYS_MS[0]);
        expect(download).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(FRIENDS_RETRY_DELAYS_MS[1] - 1);
        expect(client.on).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(download.mock.calls).toEqual([[0], [1], [2]]);
        expect(client.clearStores).not.toHaveBeenCalled();
        expect(initRustCrypto).toHaveBeenCalledOnce();
        expect(client.startClient).toHaveBeenCalledOnce();
    });

    it("cancels a scheduled retry when signing out", async () => {
        const { connection, client } = await fixture();
        download.mockRejectedValue(new Error("Offline"));
        await connection.init();
        await connection.destroy();
        await vi.advanceTimersByTimeAsync(FRIENDS_RETRY_DELAYS_MS[0]);
        expect(download).toHaveBeenCalledOnce();
        expect(client.logout).toHaveBeenCalledOnce();
        expect(client.startClient).not.toHaveBeenCalled();
    });

    it("shares one in-flight fetch and cannot start a signed-out session when it finishes", async () => {
        const { connection, client, loadMatrixCrypto } = await fixture();
        let finish!: () => void;
        download.mockReturnValue(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const prefetch = loadMatrixCrypto();
        const initialized = connection.init();
        await Promise.resolve();
        await connection.destroy();
        finish();
        await Promise.all([prefetch, initialized]);
        expect(download).toHaveBeenCalledOnce();
        expect(client.initRustCrypto).not.toHaveBeenCalled();
        expect(client.clearStores).not.toHaveBeenCalled();
        expect(client.startClient).not.toHaveBeenCalled();
    });
});
