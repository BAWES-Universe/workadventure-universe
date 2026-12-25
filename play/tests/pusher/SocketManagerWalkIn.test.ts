import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";
import {
    PlayerDetailsUpdatedMessage,
    PositionMessage_Direction,
    SayMessageType,
    SetPlayerDetailsMessage,
    UserJoinedZoneMessage,
    type SubMessage,
} from "@workadventure/messages";
import type { SpaceConnection } from "../../src/pusher/models/SpaceConnection";
import { UserDescriptor } from "../../src/pusher/models/Zone";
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
            recordVisit: vi.fn().mockResolvedValue(undefined),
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

    it("counts as one visit, which looking in did not", () => {
        const { socket, data } = makeSocket(true);
        const socketManager = new SocketManager(mock<SpaceConnection>());
        expect(data.recordVisit).not.toHaveBeenCalled();

        socketManager.handleWalkIn(socket, walkIn);
        socketManager.handleWalkIn(socket, walkIn);

        expect(data.recordVisit).toHaveBeenCalledTimes(1);
    });

    it("still puts the player in the room when the visit cannot be saved", async () => {
        const { socket, data, write } = makeSocket(true);
        data.recordVisit.mockRejectedValue(new Error("Orbit is away"));
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});

        new SocketManager(mock<SpaceConnection>()).handleWalkIn(socket, walkIn);

        expect(write).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(1));
        logged.mockRestore();
    });

    it("does nothing for someone who is already in the room", () => {
        const { socket, data, write } = makeSocket(false);
        new SocketManager(mock<SpaceConnection>()).handleWalkIn(socket, walkIn);
        expect(write).not.toHaveBeenCalled();
        expect(data.recordVisit).not.toHaveBeenCalled();
    });
});

describe("who someone looking in sees", () => {
    const person = (userId: number, shareRoom: string, x = 0) =>
        UserDescriptor.createFromUserJoinedZoneMessage(
            UserJoinedZoneMessage.fromPartial({
                userId,
                userUuid: `uuid-${userId}`,
                name: `Person ${userId}`,
                position: { x, y: 0, moving: false, direction: PositionMessage_Direction.DOWN },
                // Without Orbit nobody chooses
                sharing: shareRoom ? { shareRoom, universes: [`home-${userId}`], hiddenFrom: [] } : undefined,
            })
        );

    function viewer(lookingIn: boolean) {
        const sent: SubMessage["message"][] = [];
        const data = {
            userUuid: "alice",
            isLogged: true,
            roomId: ROOM,
            disconnecting: false,
            lookingIn: lookingIn || undefined,
            hiddenPeople: undefined as Map<number, UserDescriptor> | undefined,
            spaces: new Set<string>(),
            backConnection: { write: vi.fn() },
            batchedMessages: { event: "", payload: { push: ({ message }: SubMessage) => sent.push(message) } },
            batchTimeout: 0,
        };
        const names = () =>
            sent.flatMap((message) => (message?.$case === "userJoinedMessage" ? [message.userJoinedMessage.name] : []));
        return { socket: { getUserData: () => data } as unknown as Socket, sent, names };
    }
    const walkIn = { position: { x: 10, y: 20, direction: PositionMessage_Direction.DOWN, moving: false } };

    it("leaves out whoever shares their room with friends or with nobody, in all they do", () => {
        const { socket, sent, names } = viewer(true);
        const socketManager = new SocketManager(mock<SpaceConnection>());

        socketManager.onUserEnters(person(1, ""), socket);
        socketManager.onUserEnters(person(2, "everyone"), socket);
        socketManager.onUserEnters(person(3, "friends"), socket);
        socketManager.onUserEnters(person(4, "nobody"), socket);
        expect(names()).toEqual(["Person 1", "Person 2"]);

        sent.length = 0;
        socketManager.onUserMoves(person(4, "nobody", 50), socket);
        socketManager.onEmote({ actorUserId: 4, emote: "wave" }, socket);
        socketManager.onPlayerDetailsUpdated(PlayerDetailsUpdatedMessage.fromPartial({ userId: 4 }), socket);
        socketManager.onUserLeaves(4, socket);
        expect(sent).toEqual([]);

        // Someone they do see still does all of it
        socketManager.onUserMoves(person(1, "", 50), socket);
        socketManager.onUserLeaves(1, socket);
        expect(sent.map((message) => message?.$case)).toEqual(["userMovedMessage", "userLeftMessage"]);
    });

    it("shows everyone once they walk in, where they stand now", () => {
        const { socket, sent } = viewer(true);
        const socketManager = new SocketManager(mock<SpaceConnection>());
        socketManager.onUserEnters(person(3, "friends"), socket);
        socketManager.onUserEnters(person(4, "nobody"), socket);
        socketManager.onUserMoves(person(4, "nobody", 50), socket);
        socketManager.onUserLeaves(3, socket);
        expect(sent).toEqual([]);

        socketManager.handleWalkIn(socket, walkIn);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
            $case: "userJoinedMessage",
            userJoinedMessage: { name: "Person 4", position: { x: 50 } },
        });

        // And from now on as they come
        socketManager.onUserEnters(person(5, "nobody"), socket);
        expect(sent).toHaveLength(2);
    });

    it("goes by a choice they change while they are looked at", () => {
        const { socket, sent } = viewer(true);
        const socketManager = new SocketManager(mock<SpaceConnection>());
        const changes = (userId: number, shareRoom: string) => {
            sent.length = 0;
            socketManager.onSharingChanged(person(userId, shareRoom), socket);
            return sent.map((message) => message?.$case);
        };
        socketManager.onUserEnters(person(1, "everyone"), socket);
        expect(changes(1, "everyone")).toEqual([]);
        expect(changes(1, "members")).toEqual(["userLeftMessage"]);
        expect(changes(1, "nobody")).toEqual([]);
        expect(changes(1, "everyone")).toEqual(["userJoinedMessage"]);
    });

    it("holds the words above people's heads until they walk in, and then shows the ones still there", () => {
        const { socket, sent } = viewer(true);
        const socketManager = new SocketManager(mock<SpaceConnection>());
        const says = (userId: number, message: string) =>
            socketManager.onPlayerDetailsUpdated(
                PlayerDetailsUpdatedMessage.fromPartial({
                    userId,
                    details: { sayMessage: { message, type: SayMessageType.SpeechBubble }, outlineColor: 7 },
                }),
                socket
            );
        const heard = () =>
            sent.flatMap((message) => {
                if (message?.$case === "userJoinedMessage") return message.userJoinedMessage.sayMessage ?? [];
                if (message?.$case !== "playerDetailsUpdatedMessage") return [];
                return message.playerDetailsUpdatedMessage.details?.sayMessage ?? [];
            });

        const talking = person(1, "");
        talking.updateDetails(
            SetPlayerDetailsMessage.fromPartial({
                sayMessage: { message: "Hello", type: SayMessageType.ThinkingCloud },
            })
        );
        socketManager.onUserEnters(talking, socket);
        socketManager.onUserEnters(person(2, ""), socket);
        socketManager.onUserEnters(person(5, ""), socket);
        says(2, "Anyone here?");
        says(2, "");
        says(5, "Bye");
        socketManager.onUserLeaves(5, socket);
        expect(heard()).toEqual([]);
        // The rest of what changed about them is told as ever
        expect(sent.filter((message) => message?.$case === "playerDetailsUpdatedMessage")).toHaveLength(3);

        socketManager.handleWalkIn(socket, walkIn);
        expect(heard().map(({ message }) => message)).toEqual(["Hello"]);
        says(2, "Welcome");
        expect(heard().map(({ message }) => message)).toEqual(["Hello", "Welcome"]);
    });

    it("hides nobody from someone in the room", () => {
        const { socket, names } = viewer(false);
        new SocketManager(mock<SpaceConnection>()).onUserEnters(person(4, "nobody"), socket);
        expect(names()).toEqual(["Person 4"]);
    });

    it("shows a friend who shares their room with friends, not one who shares it with nobody", () => {
        const looker = {
            lookingIn: true,
            roomId: ROOM,
            userUuid: "alice",
            friendUuids: new Set(["uuid-3", "uuid-4"]),
            sharing: { shareRoom: "everyone", universes: ["home-6", "home-7"], hiddenFrom: ["uuid-7"] },
        };
        expect(person(3, "friends").mayBeSeenBy(looker)).toBe(true);
        expect(person(4, "nobody").mayBeSeenBy(looker)).toBe(false);
        expect(person(5, "friends").mayBeSeenBy(looker)).toBe(false);
        // Until the friends are known, nobody is shown who may turn out not to be one
        expect(person(3, "friends").mayBeSeenBy({ ...looker, friendUuids: undefined })).toBe(false);
        // Someone from a universe of theirs, not a stranger, and nobody they blocked
        expect(person(6, "members").mayBeSeenBy(looker)).toBe(true);
        expect(person(8, "members").mayBeSeenBy(looker)).toBe(false);
        expect(person(7, "everyone").mayBeSeenBy(looker)).toBe(false);
    });
});
