import { describe, expect, it, vi } from "vitest";
import { AvailabilityStatus, JoinRoomMessage, PositionMessage_Direction } from "@workadventure/messages";
import type { Admin } from "../src/Model/Admin";
import { GameRoom } from "../src/Model/GameRoom";
import type { User, UserSocket } from "../src/Model/User";
import type { RoomSocket } from "../src/RoomManager";
import { describeRoom } from "../src/Services/RoomDescription";

// Someone who only looks in is connected to the room but is not in it: nobody is told about them, they meet nobody and
// they are in no count. When they walk in, they are in the room like anyone who joined it.

async function makeRoom() {
    const calls = { connected: 0, enters: 0, leaves: 0, moves: 0, details: 0, emotes: 0 };
    const room = await GameRoom.create(
        "https://play.workadventu.re/_/global/localhost/test.json",
        () => calls.connected++,
        () => {},
        160,
        160,
        () => calls.enters++,
        () => calls.moves++,
        () => calls.leaves++,
        () => calls.emotes++,
        () => {},
        () => calls.details++,
        () => {}
    );
    // Someone is looking at the zone where everybody stands
    room.addZoneListener({} as RoomSocket, 0, 0);
    return { room, calls };
}

function join(room: GameRoom, uuid: string, lookingIn: boolean, x = 100): Promise<User> {
    return room.join(
        { write: () => {} } as unknown as UserSocket,
        JoinRoomMessage.fromPartial({
            userUuid: uuid,
            IPAddress: "10.0.0.2",
            name: uuid,
            roomId: "_/global/test.json",
            availabilityStatus: AvailabilityStatus.ONLINE,
            positionMessage: { x, y: 100, direction: PositionMessage_Direction.DOWN, moving: false },
            lookingIn,
        })
    );
}

const at = (x: number) => ({ x, y: 100, direction: "down", moving: false });

describe("looking in a room", () => {
    it("tells nobody and starts no bubble with the people there", async () => {
        const { room, calls } = await makeRoom();
        await join(room, "inside", false, 100);
        expect(calls.enters).toBe(1);

        const looker = await join(room, "looker", true, 110);

        expect(calls).toMatchObject({ connected: 0, enters: 1 });
        expect(looker.group).toBeUndefined();
    });

    it("is not met by someone who walks next to where they would stand", async () => {
        const { room, calls } = await makeRoom();
        const looker = await join(room, "looker", true, 110);
        const walker = await join(room, "walker", false, 600);

        room.updatePosition(walker, at(111));

        expect(looker.group).toBeUndefined();
        expect(walker.group).toBeUndefined();
        expect(calls.connected).toBe(0);
    });

    it("is not counted in the room, nor named", async () => {
        const { room } = await makeRoom();
        await join(room, "inside", false);
        await join(room, "looker", true);

        expect(describeRoom(room.roomUrl, room.getUsersInside())).toMatchObject({
            nbUsers: 1,
            peopleNames: ["inside"],
        });
        // Still connected: what is sent to everyone in the room reaches them too
        expect(room.getUsers().size).toBe(2);
    });

    it("stays unseen when their status changes, when they move, react or leave", async () => {
        const { room, calls } = await makeRoom();
        const looker = await join(room, "looker", true);

        room.updatePlayerDetails(looker, {
            availabilityStatus: AvailabilityStatus.BUSY,
            chatID: "",
        } as Parameters<GameRoom["updatePlayerDetails"]>[1]);
        room.updatePosition(looker, at(120));
        room.emitEmoteEvent(looker, { emote: "x", actorUserId: looker.id });
        room.leave(looker);

        expect(calls).toEqual({ connected: 0, enters: 0, leaves: 0, moves: 0, details: 0, emotes: 0 });
        expect(looker.getAvailabilityStatus()).toBe(AvailabilityStatus.BUSY);
        expect(room.getUsers().size).toBe(0);
    });

    it("is not announced to the admins until they walk in", async () => {
        const { room } = await makeRoom();
        const admin = { sendUserJoin: vi.fn(), sendUserLeft: vi.fn() };
        const early = await join(room, "looker", true);
        room.adminJoin(admin as unknown as Admin);
        expect(admin.sendUserJoin).not.toHaveBeenCalled();

        room.walkIn(early, at(100));
        expect(admin.sendUserJoin).toHaveBeenCalledTimes(1);

        const other = await join(room, "other", true);
        room.leave(other);
        expect(admin.sendUserJoin).toHaveBeenCalledTimes(1);
        expect(admin.sendUserLeft).not.toHaveBeenCalled();
    });
});

describe("how many look in", () => {
    it("is told to everyone in the room as people start and stop, never who they are", async () => {
        const { room } = await makeRoom();
        const told: number[] = [];
        vi.spyOn(room, "dispatchRoomMessage").mockImplementation(({ message }) => {
            if (message?.$case === "lookersMessage") told.push(message.lookersMessage.count);
        });
        await join(room, "inside", false);
        expect(told).toEqual([]);

        const looker = await join(room, "looker", true);
        const other = await join(room, "other", true);
        // The same person in a second tab is still one person
        const secondTab = await join(room, "other", true);
        expect(room.lookers).toBe(0);
        for (const user of [looker, other, secondTab]) room.watch(user, true);
        expect(told).toEqual([1, 2, 2]);
        expect(room.lookers).toBe(2);

        room.walkIn(looker, at(110));
        room.leave(secondTab);
        room.leave(other);
        expect(told).toEqual([1, 2, 2, 1, 1, 0]);
    });

    it("counts someone who looks in only while the room is on their screen", async () => {
        const { room } = await makeRoom();
        const looker = await join(room, "looker", true);
        const inside = await join(room, "inside", false);

        room.watch(looker, true);
        room.watch(inside, true);
        expect(room.lookers).toBe(1);
        // Their phone shows another tab
        room.watch(looker, false);
        expect(room.lookers).toBe(0);
    });
});

describe("walking in", () => {
    it("puts them in the room where they appear, and in a bubble with whoever is next to them", async () => {
        const { room, calls } = await makeRoom();
        const inside = await join(room, "inside", false, 100);
        const looker = await join(room, "looker", true, 600);

        room.walkIn(looker, at(110));

        expect(calls.enters).toBe(2 + 1); // both people, and their bubble
        expect(looker.getPosition()).toMatchObject({ x: 110, y: 100 });
        expect(looker.lookingIn).toBe(false);
        expect(looker.group).toBeDefined();
        expect(looker.group).toBe(inside.group);
        expect(calls.connected).toBe(2);
    });

    it("happens once: walking in again changes nothing", async () => {
        const { room, calls } = await makeRoom();
        const looker = await join(room, "looker", true);

        room.walkIn(looker, at(110));
        room.walkIn(looker, at(400));

        expect(calls.enters).toBe(1);
        expect(looker.getPosition().x).toBe(110);
    });

    it("lets them move and leave like anyone", async () => {
        const { room, calls } = await makeRoom();
        const looker = await join(room, "looker", true);
        room.walkIn(looker, at(110));

        room.updatePosition(looker, at(130));
        room.leave(looker);

        expect(calls).toMatchObject({ enters: 1, moves: 1, leaves: 1 });
    });
});
