import { describe, expect, it, vi } from "vitest";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});

const { getClient } = vi.hoisted(() => ({ getClient: vi.fn() }));
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));
vi.mock("../../src/pusher/services/ApiClientRepository", () => ({ apiClientRepository: { getClient } }));

import { ErrorScreenMessage } from "@workadventure/messages";
import { socketManager } from "../../src/pusher/services/SocketManager";

type Callback = (error: Error | null) => void;

/** A back that takes the request and never answers: gRPC gives up at the deadline, when one was set. */
const stalled = (_request: unknown, _metadata: unknown, options: { deadline: number }, callback: Callback) => {
    setTimeout(() => callback(new Error("4 DEADLINE_EXCEEDED")), options.deadline - Date.now());
};

describe("a back that stalls after saying which rooms it has", () => {
    it.each<[string, () => Promise<void>]>([
        ["a room's new rule", () => socketManager.emitRoomRule("https://play.test/@/u/w/r", "admin", true)],
        [
            "turning somebody away",
            () => socketManager.emitTurnAway("ali", ErrorScreenMessage.fromPartial({}), "https://play.test/@/u/w/r"),
        ],
    ])("is reported as not done for %s, rather than waited on", async (_name, send) => {
        vi.useFakeTimers();
        getClient.mockResolvedValue({ ban: stalled, setRoomRule: stalled });

        const outcome = expect(send()).rejects.toThrow("DEADLINE_EXCEEDED");
        await vi.advanceTimersByTimeAsync(3000);
        await outcome;
        vi.useRealTimers();
    });
});
