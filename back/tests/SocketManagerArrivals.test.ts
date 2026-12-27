import { afterEach, describe, expect, it, vi } from "vitest";
import { JoinRoomMessage, PositionMessage_Direction } from "@workadventure/messages";
import { User } from "../src/Model/User";
import type { UserSocket } from "../src/Model/User";
import type { Admin } from "../src/Model/Admin";
import { SocketManager } from "../src/Services/SocketManager";

vi.mock("../src/Services/MapStorageClient", () => ({ getMapStorageClient: () => ({}) }));

function socket(): UserSocket {
    return {
        writable: true,
        write: vi.fn().mockReturnValue(true),
        end: vi.fn(),
        emit: vi.fn(),
    } as unknown as UserSocket;
}

function joinMessage(uuid: string, roomId: string) {
    return JoinRoomMessage.fromPartial({
        userUuid: uuid,
        IPAddress: "10.0.0.2",
        name: uuid,
        roomId,
        positionMessage: { x: 100, y: 100, direction: PositionMessage_Direction.DOWN, moving: false },
    });
}

/** Holds the next user back while their arrival is being built. */
function slowNextArrival() {
    const create = User.create.bind(User);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const arriving = vi.spyOn(User, "create").mockImplementationOnce(async (...args) => {
        await gate;
        return create(...args);
    });
    return { release, arriving };
}

describe("a room someone is still on their way into", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("stays when the last one in it leaves", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/arriving.json";
        const manager = new SocketManager();
        const { room, user } = await manager.handleJoinRoom(socket(), joinMessage("first", roomId));

        const slow = slowNextArrival();
        const joining = manager.handleJoinRoom(socket(), joinMessage("second", roomId));
        await vi.waitFor(() => expect(slow.arriving).toHaveBeenCalled());
        manager.leaveRoom(room, user);
        slow.release();
        const second = await joining;

        expect(second.room).toBe(room);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        manager.leaveRoom(second.room, second.user);
        expect(await manager.getOrCreateRoom(roomId)).not.toBe(room);
    });

    it("is let go when the only arrival fails", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/failed.json";
        const manager = new SocketManager();
        const room = await manager.getOrCreateRoom(roomId);
        vi.spyOn(User, "create").mockRejectedValueOnce(new Error("no user"));

        await expect(manager.handleJoinRoom(socket(), joinMessage("only", roomId))).rejects.toThrow("no user");

        expect(await manager.getOrCreateRoom(roomId)).not.toBe(room);
    });

    it("is looked up again when it was let go before the arrival reached it", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/released.json";
        const manager = new SocketManager();
        const first = await manager.handleJoinRoom(socket(), joinMessage("first", roomId));
        manager.leaveRoom(first.room, first.user);
        vi.spyOn(manager, "getOrCreateRoom").mockResolvedValueOnce(first.room);

        const second = await manager.handleJoinRoom(socket(), joinMessage("second", roomId));

        expect(second.room).not.toBe(first.room);
    });

    it("is not taken down by a late leave from the room it replaced", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/replaced.json";
        const manager = new SocketManager();
        const admin = { sendUserJoin: vi.fn(), sendUserLeft: vi.fn() } as unknown as Admin;
        const old = await manager.handleJoinAdminRoom(admin, roomId);
        manager.leaveAdminRoom(old, admin);
        const next = await manager.getOrCreateRoom(roomId);

        manager.leaveAdminRoom(old, admin);

        expect(await manager.getOrCreateRoom(roomId)).toBe(next);
    });

    it("stays while a variable is being saved for it", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/variable.json";
        const manager = new SocketManager();
        const admin = { sendUserJoin: vi.fn(), sendUserLeft: vi.fn() } as unknown as Admin;
        const room = await manager.getOrCreateRoom(roomId);
        let release = () => {};
        const writing = new Promise<void>((resolve) => {
            release = resolve;
        });
        const set = vi.spyOn(room, "setVariable").mockReturnValueOnce(writing);
        const saving = manager.saveVariable(roomId, "door", "open");
        await vi.waitFor(() => expect(set).toHaveBeenCalled());

        // The last one to watch the room goes while the value is on its way.
        manager.leaveAdminRoom(await manager.handleJoinAdminRoom(admin, roomId), admin);

        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        release();
        await saving;
    });

    it("keeps a value set from outside on a room nobody is in", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/outside.json";
        const manager = new SocketManager();

        await manager.saveVariable(roomId, "door", '"open"');

        expect(await manager.readVariable(roomId, "door")).toBe('"open"');
    });

    it("keeps a value set from outside when an arrival under way at the time then fails", async () => {
        const roomId = "https://play.workadventu.re/_/global/localhost/outside-and-failed.json";
        const manager = new SocketManager();
        const room = await manager.getOrCreateRoom(roomId);
        let fail = (_reason: Error) => {};
        const gate = new Promise<never>((_resolve, reject) => {
            fail = reject;
        });
        const arriving = vi.spyOn(User, "create").mockImplementationOnce(() => gate);
        const joining = manager.handleJoinRoom(socket(), joinMessage("late", roomId));
        await vi.waitFor(() => expect(arriving).toHaveBeenCalled());

        await manager.saveVariable(roomId, "door", '"open"');
        fail(new Error("no user"));
        await expect(joining).rejects.toThrow("no user");

        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(await manager.readVariable(roomId, "door")).toBe('"open"');
    });
});
