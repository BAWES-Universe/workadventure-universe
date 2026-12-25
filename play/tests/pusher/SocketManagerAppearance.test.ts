import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeAppearanceQuery } from "@workadventure/messages";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});

vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));

import { AppearanceRefusal } from "../../src/pusher/services/AppearanceChange";
import type { Socket } from "../../src/pusher/services/SocketManager";
import { socketManager } from "../../src/pusher/services/SocketManager";

function player() {
    const write = vi.fn();
    const data = {
        roomId: "http://play.test/@/uni/world/room",
        userUuid: "guest-uuid",
        isLogged: false,
        name: "Old",
        characterTextures: [],
        spaces: new Set<string>(),
        backConnection: { write },
    };
    return { write, data, client: { getUserData: () => data } as unknown as Socket };
}

const rename = (client: Socket, name: string) =>
    socketManager.handleChangeAppearanceQuery(client, ChangeAppearanceQuery.fromPartial({ name }));

describe("changing your name while in the room", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it("lets one change wait behind the one being applied, and turns the rest down", async () => {
        const { client, data } = player();
        const first = rename(client, "One");
        const second = rename(client, "Two");
        await expect(rename(client, "Three")).rejects.toThrow(AppearanceRefusal);
        await Promise.all([first, second]);
        expect(data.name).toBe("Two");
        await expect(rename(client, "Four")).resolves.toMatchObject({ name: "Four" });
    });

    it("turns a player down after twenty changes in a minute", async () => {
        const { client, write } = player();
        // One after the other, so that none is turned down for waiting
        await Array.from({ length: 20 }).reduce<Promise<unknown>>(
            (before, _, i) => before.then(() => rename(client, `Name ${i}`)),
            Promise.resolve()
        );
        await expect(rename(client, "Again")).rejects.toThrow(AppearanceRefusal);
        expect(write).toHaveBeenCalledTimes(20);
    });

    it("shows nothing once the player's browser has given up waiting", async () => {
        const { client, data, write } = player();
        const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const late = rename(client, "Sara");
        now.mockReturnValue(1_000_000 + 12_001);
        await expect(late).rejects.toThrow(AppearanceRefusal);
        expect(data.name).toBe("Old");
        expect(write).not.toHaveBeenCalled();
    });

    it("still answers when a space could not be told after the room was", async () => {
        const { client, data, write } = player();
        data.spaces.add("left-already");
        const inner = socketManager as unknown as {
            spaces: Map<string, unknown>;
            checkClientIsPartOfSpace: () => Promise<void>;
        };
        inner.spaces.set("left-already", {});
        vi.spyOn(inner, "checkClientIsPartOfSpace").mockRejectedValue(new Error("not in this space"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(rename(client, "Sara")).resolves.toMatchObject({ name: "Sara" });
        expect(write).toHaveBeenCalled();
        inner.spaces.delete("left-already");
    });
});
