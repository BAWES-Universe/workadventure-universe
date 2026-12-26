import { EventEmitter } from "events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameRoom } from "../src/Model/GameRoom";
import { roomManager } from "../src/RoomManager";
import { socketManager } from "../src/Services/SocketManager";

// A lookup can wait for a room's missing WAM, so a caller can leave before it has been registered.
function slow<T>(result: T, order: string[]) {
    let finish!: () => void;
    const promise = new Promise<T>((resolve) => {
        finish = () => {
            order.push("added");
            resolve(result);
        };
    });
    return { promise, finish: () => finish() };
}

function fakeCall() {
    return Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn(), request: { room: "room" } });
}

const settle = () =>
    new Promise<void>((resolve) => {
        setImmediate(resolve);
    });

describe("a caller that leaves while it is still being registered", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each(["cancelled", "close"])("is removed from the room's listeners afterwards (%s)", async (event) => {
        const order: string[] = [];
        const adding = slow<void>(undefined, order);
        vi.spyOn(socketManager, "addRoomListener").mockReturnValue(adding.promise);
        vi.spyOn(socketManager, "removeRoomListener").mockImplementation(() => {
            order.push("removed");
            return Promise.resolve();
        });
        const call = fakeCall();
        roomManager.listenRoom(call as never);
        call.emit("data", { message: { $case: "initRoomMessage", initRoomMessage: { roomId: "room" } } });
        await settle();

        call.emit(event);
        await settle();
        adding.finish();
        await settle();

        expect(order).toEqual(["added", "removed"]);
    });

    it.each([
        ["listenVariable", "addVariableListener", "removeVariableListener"],
        ["listenEvent", "addEventListener", "removeEventListener"],
    ] as const)("is removed afterwards from %s", async (method, add, remove) => {
        const order: string[] = [];
        const adding = slow<void>(undefined, order);
        vi.spyOn(socketManager, add).mockReturnValue(adding.promise);
        vi.spyOn(socketManager, remove).mockImplementation(() => {
            order.push("removed");
            return Promise.resolve();
        });
        const call = fakeCall();
        roomManager[method](call as never);

        call.emit("cancelled");
        await settle();
        adding.finish();
        await settle();

        expect(order).toEqual(["added", "removed"]);
    });

    it("leaves the zones before the room, and only once however often the end is reported", async () => {
        const order: string[] = [];
        vi.spyOn(socketManager, "addRoomListener").mockResolvedValue();
        vi.spyOn(socketManager, "addZoneListener").mockResolvedValue();
        vi.spyOn(socketManager, "removeZoneListener").mockImplementation(() => {
            order.push("zone");
            return Promise.resolve();
        });
        vi.spyOn(socketManager, "removeRoomListener").mockImplementation(() => {
            order.push("room");
            return Promise.resolve();
        });
        const call = fakeCall();
        roomManager.listenRoom(call as never);
        call.emit("data", { message: { $case: "initRoomMessage", initRoomMessage: { roomId: "room" } } });
        call.emit("data", { message: { $case: "subscribeZoneMessage", subscribeZoneMessage: { x: 1, y: 2 } } });
        await settle();

        call.emit("cancelled");
        call.emit("close");
        await settle();

        expect(order).toEqual(["zone", "room"]);
    });

    it("leaves as an admin once in", async () => {
        const order: string[] = [];
        const joining = slow({} as GameRoom, order);
        vi.spyOn(socketManager, "handleJoinAdminRoom").mockReturnValue(joining.promise);
        vi.spyOn(socketManager, "leaveAdminRoom").mockImplementation(() => {
            order.push("removed");
        });
        const call = fakeCall();
        roomManager.adminRoom(call as never);
        call.emit("data", { message: { $case: "subscribeToRoom", subscribeToRoom: "room" } });

        call.emit("end");
        await settle();
        joining.finish();
        await settle();

        expect(order).toEqual(["added", "removed"]);
    });
});
