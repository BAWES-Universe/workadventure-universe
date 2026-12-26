import { describe, expect, it, vi } from "vitest";
import { ErrorScreenMessage, JoinRoomMessage, PositionMessage_Direction } from "@workadventure/messages";
import type { ConnectCallback, DisconnectCallback } from "../src/Model/GameRoom";
import { GameRoom } from "../src/Model/GameRoom";
import type { Group } from "../src/Model/Group";
import type { User, UserSocket } from "../src/Model/User";
import type { EmoteCallback } from "../src/Model/Zone";
import { socketManager } from "../src/Services/SocketManager";

// map-storage cannot be reached, for instance while it is being redeployed.
vi.mock("../src/Services/MapStorageClient", () => ({
    getMapStorageClient: () => ({
        handleUpdateMapToNewestMessage: (_message: unknown, callback: (err: Error | null) => void) => {
            callback(new Error("14 UNAVAILABLE: No connection established"));
        },
    }),
}));

function createMockUserSocket(): UserSocket {
    return {
        writable: true,
        write: vi.fn(),
    } as unknown as UserSocket;
}

function createJoinRoomMessage(uuid: string, x: number, y: number): JoinRoomMessage {
    return JoinRoomMessage.fromPartial({
        userUuid: uuid,
        IPAddress: "10.0.0.2",
        name: "foo",
        roomId: "https://play.workadventu.re/_/global/localhost/test.json",
        positionMessage: {
            x,
            y,
            direction: PositionMessage_Direction.DOWN,
            moving: false,
        },
    } as const);
}

const emote: EmoteCallback = (emoteEventMessage, listener): void => {};

async function createRoomWithWam(wamUrl: string | undefined = "http://map-storage/test.wam"): Promise<GameRoom> {
    const connect: ConnectCallback = (user: User, group: Group): void => {};
    const disconnect: DisconnectCallback = (user: User, group: Group): void => {};
    const room = await GameRoom.create(
        "https://play.workadventu.re/_/global/localhost/test.json",
        connect,
        disconnect,
        160,
        160,
        () => {},
        () => {},
        () => {},
        emote,
        () => {},
        () => {},
        () => {}
    );
    // The room's map is stored in map-storage, so joining asks map-storage for the latest edits.
    (room as unknown as { _wamUrl: string | undefined })._wamUrl = wamUrl;
    return room;
}

describe("SocketManager.handleJoinRoom", () => {
    it("removes the user from the room when map-storage cannot be reached", async () => {
        const room = await createRoomWithWam();
        vi.spyOn(socketManager, "getOrCreateRoom").mockResolvedValue(room);

        // Someone is already standing there.
        const present = await room.join(createMockUserSocket(), createJoinRoomMessage("present", 100, 100));

        // A bot joins right next to them while map-storage is down.
        await expect(
            socketManager.handleJoinRoom(createMockUserSocket(), createJoinRoomMessage("bot", 101, 100))
        ).rejects.toThrow("UNAVAILABLE");

        // The failed join leaves no ghost behind, and no bubble with it.
        expect(room.getUsersByUuid("bot").size).toBe(0);
        expect([...room.getUsers().values()]).toEqual([present]);
        expect(present.group).toBeUndefined();
    });
});

describe("SocketManager and somebody on their way in", () => {
    it("gives them a room rule told before they were inside", async () => {
        const room = await createRoomWithWam();
        vi.spyOn(socketManager, "getOrCreateRoom").mockResolvedValue(room);
        const joinRoomMessage = createJoinRoomMessage("late", 100, 100);
        await socketManager.tellRoomRule(joinRoomMessage.roomId, "admin,finance");

        const socket = createMockUserSocket();
        const user = await room.join(socket, joinRoomMessage);
        const join = vi.spyOn(room, "join").mockResolvedValue(user);
        const written = vi.spyOn(user, "write");
        await expect(socketManager.handleJoinRoom(socket, joinRoomMessage)).rejects.toThrow("UNAVAILABLE");
        join.mockRestore();

        expect(written).toHaveBeenCalledWith({
            $case: "roomRuleMessage",
            roomRuleMessage: { openTo: "admin,finance", roomPrivate: undefined, held: true },
        });
    });

    it.each<[string, string, boolean, boolean]>([
        ["holds a room turned private", "", true, true],
        ["holds no rule that lifts the one before, which may be older than their door's answer", "", false, false],
    ])("%s", async (_name, openTo, roomPrivate, held) => {
        const room = await createRoomWithWam();
        vi.spyOn(socketManager, "getOrCreateRoom").mockResolvedValue(room);
        const joinRoomMessage = createJoinRoomMessage("late", 100, 100);
        await socketManager.tellRoomRule(joinRoomMessage.roomId, "admin");
        await socketManager.tellRoomRule(joinRoomMessage.roomId, openTo, roomPrivate);

        const user = await room.join(createMockUserSocket(), joinRoomMessage);
        const join = vi.spyOn(room, "join").mockResolvedValue(user);
        const written = vi.spyOn(user, "write");
        await expect(socketManager.handleJoinRoom(createMockUserSocket(), joinRoomMessage)).rejects.toThrow();
        join.mockRestore();

        const rules = written.mock.calls.map(([message]) => message).filter((m) => m.$case === "roomRuleMessage");
        expect(rules).toEqual(
            held ? [{ $case: "roomRuleMessage", roomRuleMessage: { openTo, roomPrivate, held: true } }] : []
        );
    });

    it.each([
        ["turns away, with the screen,", ErrorScreenMessage.fromPartial({ code: "MEMBERS_ONLY" })],
        ["bans, with the ban message,", undefined],
    ])("%s somebody who joins while the room is still loading", async (_name, screen) => {
        const room = await createRoomWithWam();
        const rooms = socketManager as unknown as { roomsPromises: Map<string, Promise<typeof room>> };
        const joinRoomMessage = createJoinRoomMessage("late", 100, 100);
        let loaded: () => void = () => {};
        const loading = new Promise<typeof room>((resolve) => {
            loaded = () => resolve(room);
        });
        rooms.roomsPromises.set(joinRoomMessage.roomId, loading);
        vi.spyOn(socketManager, "getOrCreateRoom").mockImplementation(async () => await loading);
        const socket = createMockUserSocket();
        const written = vi.spyOn(socket, "write");
        const ended = vi.fn();
        socket.end = ended;

        const joining = socketManager.handleJoinRoom(socket, joinRoomMessage);
        const banned = socketManager.banUser(joinRoomMessage.roomId, joinRoomMessage.userUuid, "Out", screen);
        expect(ended).not.toHaveBeenCalled();
        loaded();
        const [{ user }] = await Promise.all([joining, banned]);
        rooms.roomsPromises.delete(joinRoomMessage.roomId);

        expect(written.mock.calls.map(([sent]) => sent.message)).toEqual([
            screen
                ? { $case: "errorScreenMessage", errorScreenMessage: screen }
                : { $case: "banUserMessage", banUserMessage: { message: "Out", type: "banned" } },
        ]);
        expect(ended).toHaveBeenCalled();
        expect(user.disconnected).toBe(true);
        expect(room.getUsers().size).toBe(0);
    });

    it("turns them away with the screen on the wire at once, not held until they are in", async () => {
        const room = await createRoomWithWam();
        const write = vi.fn();
        const end = vi.fn();
        const socket = { writable: true, write, end } as unknown as UserSocket;
        await room.join(socket, createJoinRoomMessage("turned", 100, 100));
        const rooms = (socketManager as unknown as { roomsPromises: Map<string, Promise<GameRoom>> }).roomsPromises;
        rooms.set("turned-room", Promise.resolve(room));
        const errorScreen = ErrorScreenMessage.fromPartial({ type: "error", code: "ROOM" });

        await socketManager.banUser("turned-room", "turned", "", errorScreen);

        expect(write).toHaveBeenCalledWith({
            message: { $case: "errorScreenMessage", errorScreenMessage: errorScreen },
        });
        expect(end).toHaveBeenCalled();
        rooms.delete("turned-room");
    });
});
