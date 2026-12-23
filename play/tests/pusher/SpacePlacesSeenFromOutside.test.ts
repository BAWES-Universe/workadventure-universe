import type { SubMessage } from "@workadventure/messages";
import { SpaceUser } from "@workadventure/messages";
import { describe, expect, it } from "vitest";
import { EventProcessor } from "../../src/pusher/models/EventProcessor";
import type { Space, SpaceUserExtended } from "../../src/pusher/models/Space";
import { SpaceToFrontDispatcher } from "../../src/pusher/models/SpaceToFrontDispatcher";
import type { SocketData } from "../../src/pusher/models/Websocket/SocketData";
import type { Socket } from "../../src/pusher/services/SocketManager";

// The People list of a world says which room each person is in. Someone who only looks into a room has not walked in
// anywhere, so they are told it only by those who share it with them.

const CAFE = { playUri: "http://play.example.com/@/t/w/cafe", roomName: "Café" };

function person(uuid: string, shareRoom?: string): SpaceUserExtended {
    return {
        ...SpaceUser.fromPartial({ spaceUserId: `s-${uuid}`, uuid, name: uuid, shareRoom, ...CAFE }),
        lowercaseName: uuid,
    };
}

function world(viewer: Partial<SocketData>, people: SpaceUserExtended[] = []) {
    const sent: SubMessage[] = [];
    const data = { userUuid: "alice", emitInBatch: (message: SubMessage) => sent.push(message), ...viewer };
    const socket = { getUserData: () => data } as unknown as Socket;
    const space = {
        name: "t.world",
        localName: "world",
        users: new Map<string, SpaceUserExtended>(),
        _localConnectedUser: new Map([["s-alice", socket]]),
        _localWatchers: new Set(["s-alice"]),
    } as unknown as Space;
    const dispatcher = new SpaceToFrontDispatcher(space, new EventProcessor());
    dispatcher.handleMessage({
        message: { $case: "initSpaceUsersMessage", initSpaceUsersMessage: { spaceName: "t.world", users: people } },
    });
    /** Each person's room, as this viewer knows it after everything they were sent */
    const rooms = () => {
        const known = new Map<string, string | undefined>();
        for (const { message } of sent) {
            if (message?.$case === "initSpaceUsersMessage") {
                for (const user of message.initSpaceUsersMessage.users) known.set(user.spaceUserId, user.playUri);
            } else if (message?.$case === "addSpaceUserMessage") {
                const { user } = message.addSpaceUserMessage;
                if (user) known.set(user.spaceUserId, user.playUri);
            } else if (message?.$case === "updateSpaceUserMessage") {
                const { user, updateMask } = message.updateSpaceUserMessage;
                if (user && updateMask?.includes("playUri")) known.set(user.spaceUserId, user.playUri);
            }
        }
        return Object.fromEntries([...known].map(([id, playUri]) => [id.slice(2), playUri === CAFE.playUri]));
    };
    return { dispatcher, socket, data, sent, rooms };
}

const PEOPLE = [
    person("open"),
    person("everyone", "everyone"),
    person("friends", "friends"),
    person("nobody", "nobody"),
];

describe("which rooms someone looking in is told", () => {
    it("leaves out the room of people who share it with friends or with nobody", async () => {
        const { dispatcher, socket, sent, rooms } = world({ lookingIn: true }, PEOPLE);
        await dispatcher.notifyMeInit(socket);
        expect(rooms()).toEqual({ open: true, everyone: true, friends: false, nobody: false });

        dispatcher.handleMessage({
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: { spaceName: "t.world", user: person("late", "nobody"), filterType: 0 },
            },
        } as Parameters<typeof dispatcher.handleMessage>[0]);
        expect(rooms()).toMatchObject({ late: false });
        // Nobody is told that someone chose this
        expect(JSON.stringify(sent)).not.toContain("shareRoom");
    });

    it("leaves it out when they change rooms, and passes on everything else about them", async () => {
        const { dispatcher, socket, sent, rooms } = world({ lookingIn: true }, PEOPLE);
        await dispatcher.notifyMeInit(socket);
        const update = (user: Partial<SpaceUser>, updateMask: string[]) =>
            dispatcher.handleMessage({
                message: {
                    $case: "updateSpaceUserMessage",
                    updateSpaceUserMessage: {
                        spaceName: "t.world",
                        user: SpaceUser.fromPartial({ spaceUserId: "s-nobody", ...user }),
                        updateMask,
                    },
                },
            });
        update(CAFE, ["playUri", "roomName"]);
        expect(rooms().nobody).toBe(false);
        expect(JSON.stringify(sent.at(-1))).not.toContain("Café");

        update({ availabilityStatus: 3 }, ["availabilityStatus"]);
        expect(sent.at(-1)?.message).toMatchObject({
            updateSpaceUserMessage: { user: { availabilityStatus: 3 }, updateMask: ["availabilityStatus"] },
        });
    });

    it("tells a friend the room of who shares it with friends, once their friends are known", async () => {
        const { dispatcher, socket, data, rooms } = world({ lookingIn: true }, PEOPLE);
        await dispatcher.notifyMeInit(socket);
        data.friendUuids = new Set(["friends", "nobody"]);
        dispatcher.showPlacesNowSeen(socket);
        expect(rooms()).toEqual({ open: true, everyone: true, friends: true, nobody: false });
    });

    it("tells every room once they walk in, as the People list does today", async () => {
        const { dispatcher, socket, data, rooms } = world({ lookingIn: true }, PEOPLE);
        await dispatcher.notifyMeInit(socket);
        data.lookingIn = undefined;
        dispatcher.showPlacesNowSeen(socket);
        expect(rooms()).toEqual({ open: true, everyone: true, friends: true, nobody: true });
    });
});
