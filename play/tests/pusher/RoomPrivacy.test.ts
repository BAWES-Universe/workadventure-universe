import type { SubMessage } from "@workadventure/messages";
import { SpaceUser } from "@workadventure/messages";
import { describe, expect, it } from "vitest";
import { EventProcessor } from "../../src/pusher/models/EventProcessor";
import { asSeenBy } from "../../src/pusher/models/RoomPrivacy";
import type { Space } from "../../src/pusher/models/Space";
import { SpaceToFrontDispatcher } from "../../src/pusher/models/SpaceToFrontDispatcher";
import type { Socket } from "../../src/pusher/services/SocketManager";

const FINANCE = "https://play.test/@/acme/hq/finance";
const LOBBY = "https://play.test/@/acme/hq/lobby";

const amira = SpaceUser.fromPartial({
    spaceUserId: "amira",
    name: "Amira",
    playUri: FINANCE,
    roomName: "Finance",
    roomOpenTo: "admin,finance",
});

function watcher(roomId: string, tags: string[]) {
    const received: SubMessage[] = [];
    const socket = {
        getUserData: () => ({
            roomId,
            tags,
            emitInBatch: (message: SubMessage) => received.push(message),
        }),
    } as unknown as Socket;
    /** The room as this watcher was last told it, or what else they were told. */
    const told = () =>
        received.map(({ message }) => {
            if (message?.$case === "addSpaceUserMessage") {
                const { playUri, roomName, roomOpenTo } = message.addSpaceUserMessage.user ?? {};
                return { add: { playUri, roomName, roomOpenTo } };
            }
            if (message?.$case === "updateSpaceUserMessage") {
                const { updateMask, user } = message.updateSpaceUserMessage;
                return { update: updateMask, roomOpenTo: user?.roomOpenTo };
            }
            return message?.$case;
        });
    return { socket, told, received };
}

function dispatcherFor(sockets: Record<string, Socket>) {
    const space = {
        name: "world",
        localName: "world",
        users: new Map(),
        _localConnectedUser: new Map(Object.entries(sockets)),
        _localWatchers: new Set(Object.keys(sockets)),
    } as unknown as Space;
    return new SpaceToFrontDispatcher(space, new EventProcessor());
}

const add = (user: SpaceUser) => ({
    message: { $case: "addSpaceUserMessage" as const, addSpaceUserMessage: { spaceName: "world", user } },
});

const newRule = (roomOpenTo: string) => ({
    message: {
        $case: "updateSpaceUserMessage" as const,
        updateSpaceUserMessage: {
            spaceName: "world",
            user: SpaceUser.fromPartial({ spaceUserId: "amira", roomOpenTo }),
            updateMask: ["roomOpenTo"],
        },
    },
});

const shown = { add: { playUri: FINANCE, roomName: "Finance", roomOpenTo: undefined } };
const hidden = { add: { playUri: "", roomName: "Private room", roomOpenTo: undefined } };

describe("a room kept to chosen roles, in the world's people list", () => {
    it("is named to those in it and to holders of a role that opens it", () => {
        expect(asSeenBy({ roomId: FINANCE, tags: [] }, amira)).toMatchObject({ playUri: FINANCE });
        expect(asSeenBy({ roomId: LOBBY, tags: ["finance"] }, amira)).toMatchObject({ playUri: FINANCE });
        expect(asSeenBy({ roomId: LOBBY, tags: ["member"] }, amira)).toMatchObject({
            playUri: "",
            roomName: "Private room",
        });
    });

    it("gives each watcher their own view of somebody who arrives, and never the rule", () => {
        const holder = watcher(LOBBY, ["finance"]);
        const member = watcher(LOBBY, ["member"]);
        dispatcherFor({ holder: holder.socket, member: member.socket }).handleMessage(add(amira));

        expect(holder.told()).toEqual([shown]);
        expect(member.told()).toEqual([hidden]);
    });

    it("keeps it from somebody who starts watching later", async () => {
        const member = watcher(LOBBY, ["member"]);
        const dispatcher = dispatcherFor({});
        dispatcher.handleMessage({
            message: { $case: "initSpaceUsersMessage", initSpaceUsersMessage: { spaceName: "world", users: [amira] } },
        });
        await dispatcher.notifyMeInit(member.socket);

        expect(JSON.stringify(member.received)).toContain("Private room");
        expect(JSON.stringify(member.received)).not.toContain("Finance");
        expect(JSON.stringify(member.received)).not.toContain(FINANCE);
    });

    it("moves somebody out of sight when the room is kept to roles, and back when it is opened", () => {
        const holder = watcher(LOBBY, ["finance"]);
        const member = watcher(LOBBY, ["member"]);
        const dispatcher = dispatcherFor({ holder: holder.socket, member: member.socket });
        dispatcher.handleMessage(add({ ...amira, roomOpenTo: undefined }));
        member.received.length = 0;
        holder.received.length = 0;

        dispatcher.handleMessage(newRule("admin,finance"));
        expect(member.told()).toEqual(["removeSpaceUserMessage", hidden]);
        expect(holder.told()).toEqual([]);

        member.received.length = 0;
        dispatcher.handleMessage(newRule(""));
        expect(member.told()).toEqual(["removeSpaceUserMessage", shown]);
        expect(holder.told()).toEqual([]);
    });
});
