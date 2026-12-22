import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";
import { PositionMessage_Direction } from "@workadventure/messages";
import type { SpaceConnection } from "../../src/pusher/models/SpaceConnection";
import { placeOf } from "../../src/pusher/models/SpaceToBackForwarder";
import type { Socket } from "../../src/pusher/services/SocketManager";
import { SocketManager } from "../../src/pusher/services/SocketManager";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});

vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));

const ROOM = "http://play.example.com/@/t/w/r";

describe("where the others are told a player is", () => {
    it("is nowhere while they only look in", () => {
        expect(placeOf({ roomId: ROOM, roomName: "Café", lookingIn: true })).toEqual({
            playUri: "",
            roomName: undefined,
        });
    });

    it("is their room otherwise, by name when it has one", () => {
        expect(placeOf({ roomId: ROOM, roomName: "Café" })).toEqual({ playUri: ROOM, roomName: "Café" });
        expect(placeOf({ roomId: ROOM, roomName: "" })).toEqual({ playUri: ROOM, roomName: undefined });
    });
});

describe("walking in", () => {
    function makeSocket(lookingIn: boolean) {
        const write = vi.fn();
        const data = {
            userUuid: "alice",
            isLogged: true,
            roomId: ROOM,
            roomName: "Café",
            tags: [],
            disconnecting: false,
            lookingIn: lookingIn || undefined,
            spaces: new Set<string>(),
            backConnection: { write },
        };
        return { socket: { getUserData: () => data } as unknown as Socket, data, write };
    }
    const walkIn = { position: { x: 10, y: 20, direction: PositionMessage_Direction.DOWN, moving: false } };

    it("tells the back where the player appears, once", () => {
        const { socket, data, write } = makeSocket(true);
        const socketManager = new SocketManager(mock<SpaceConnection>());

        socketManager.handleWalkIn(socket, walkIn);
        socketManager.handleWalkIn(socket, walkIn);

        expect(data.lookingIn).toBeUndefined();
        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith({ message: { $case: "walkInMessage", walkInMessage: walkIn } });
    });

    it("does nothing for someone who is already in the room", () => {
        const { socket, write } = makeSocket(false);
        new SocketManager(mock<SpaceConnection>()).handleWalkIn(socket, walkIn);
        expect(write).not.toHaveBeenCalled();
    });
});
