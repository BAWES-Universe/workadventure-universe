import type { SubMessage } from "@workadventure/messages";
import { SpaceUser } from "@workadventure/messages";
import { describe, expect, it } from "vitest";
import { EventProcessor } from "../../src/pusher/models/EventProcessor";
import type { Space, SpaceUserExtended } from "../../src/pusher/models/Space";
import { SpaceToFrontDispatcher } from "../../src/pusher/models/SpaceToFrontDispatcher";
import type { SocketData } from "../../src/pusher/models/Websocket/SocketData";
import type { Socket } from "../../src/pusher/services/SocketManager";

// The People list of a world says who is online and which room each person is in. Everyone is told only of the people who
// share it with them: a stranger is a number, unless they chose otherwise or stand in the same room.

const CAFE = { playUri: "http://play.example.com/@/t/w/cafe", roomName: "Café" };
const LIBRARY = "http://play.example.com/@/t/w/library";

const shares = (shareRoom: string, universes: string[] = ["ours"], hiddenFrom: string[] = []) => ({
    shareRoom,
    universes,
    hiddenFrom,
});

function person(uuid: string, sharing?: ReturnType<typeof shares>): SpaceUserExtended {
    return {
        ...SpaceUser.fromPartial({ spaceUserId: `s-${uuid}`, uuid, name: uuid, sharing, ...CAFE }),
        lowercaseName: uuid,
    };
}

function world(viewer: Partial<SocketData>, people: SpaceUserExtended[] = [], localName = "allWorldUser") {
    const sent: SubMessage[] = [];
    const data: Partial<SocketData> = {
        userUuid: "alice",
        roomId: LIBRARY,
        sharing: shares("members"),
        emitInBatch: (message: SubMessage) => sent.push(message),
        ...viewer,
    };
    const socket = { getUserData: () => data } as unknown as Socket;
    const space = {
        name: `t.${localName}`,
        localName,
        users: new Map<string, SpaceUserExtended>(),
        _localConnectedUser: new Map([["s-alice", socket]]),
        _localWatchers: new Set(["s-alice"]),
    } as unknown as Space;
    const dispatcher = new SpaceToFrontDispatcher(space, new EventProcessor());
    dispatcher.handleMessage({
        message: { $case: "initSpaceUsersMessage", initSpaceUsersMessage: { spaceName: "t.world", users: people } },
    });
    /** Whom this viewer knows of after everything they were sent, and whether they know their room */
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
                if (!user) continue;
                expect(known.has(user.spaceUserId)).toBe(true);
                if (updateMask?.includes("playUri")) known.set(user.spaceUserId, user.playUri);
            } else if (message?.$case === "removeSpaceUserMessage") {
                expect(known.delete(message.removeSpaceUserMessage.spaceUserId)).toBe(true);
            }
        }
        return Object.fromEntries([...known].map(([id, playUri]) => [id.slice(2), playUri === CAFE.playUri]));
    };
    const add = (user: SpaceUserExtended) =>
        dispatcher.handleMessage({
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: { spaceName: "t.world", user, filterType: 0 },
            },
        } as Parameters<typeof dispatcher.handleMessage>[0]);
    const update = (uuid: string, user: Partial<SpaceUser>, updateMask = Object.keys(user)) =>
        dispatcher.handleMessage({
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName: "t.world",
                    user: SpaceUser.fromPartial({ spaceUserId: `s-${uuid}`, ...user }),
                    updateMask,
                },
            },
        });
    const remove = (uuid: string) =>
        dispatcher.handleMessage({
            message: {
                $case: "removeSpaceUserMessage",
                removeSpaceUserMessage: { spaceName: "t.world", spaceUserId: `s-${uuid}` },
            },
        });
    return { dispatcher, socket, data, sent, rooms, add, update, remove };
}

const people = () => [
    // From a world without Orbit, or a Brick
    person("open"),
    person("everyone", shares("everyone", ["theirs"])),
    person("member", shares("members")),
    person("stranger", shares("members", ["theirs"])),
    person("friends", shares("friends")),
    person("friendsOfOthers", shares("friends", ["theirs"])),
    person("nobody", shares("nobody")),
    person("blockedMe", shares("everyone", ["ours"], ["alice"])),
];
const AT_FIRST = { open: true, everyone: true, member: true, friends: false, nobody: false };

describe("whom the People list of a world tells about", () => {
    it.each([{ lookingIn: true }, {}])(
        "names who shares a universe with you or chose everyone, in their room if you may know it (%o)",
        async (viewer) => {
            const { dispatcher, socket, sent, rooms, add } = world(viewer, people());
            await dispatcher.notifyMeInit(socket);
            expect(rooms()).toEqual(AT_FIRST);

            add(person("late", shares("nobody")));
            add(person("lateStranger", shares("members", ["theirs"])));
            expect(rooms()).toEqual({ ...AT_FIRST, late: false });
            // Nobody is told what someone chose, or that they are left out
            expect(
                sent.every(({ message }) => !JSON.stringify(message).match(/shareRoom|ours|stranger|lateStranger/))
            ).toBe(true);
        }
    );

    it("tells a guest only of the ones who chose everyone", async () => {
        const { dispatcher, socket, rooms } = world({ sharing: undefined }, people());
        await dispatcher.notifyMeInit(socket);
        expect(rooms()).toEqual({ open: true, everyone: true });
    });

    it("leaves the room out when they change rooms, and passes on everything else about them", async () => {
        const { dispatcher, socket, sent, rooms, update, remove } = world({ lookingIn: true }, people());
        await dispatcher.notifyMeInit(socket);
        update("nobody", CAFE);
        expect(rooms().nobody).toBe(false);
        expect(JSON.stringify(sent.at(-1))).not.toContain("Café");

        update("nobody", { availabilityStatus: 3 });
        expect(sent.at(-1)?.message).toMatchObject({
            updateSpaceUserMessage: { user: { availabilityStatus: 3 }, updateMask: ["availabilityStatus"] },
        });

        const before = sent.length;
        update("stranger", { availabilityStatus: 3 });
        remove("stranger");
        expect(sent).toHaveLength(before);
        remove("nobody");
        expect(rooms()).not.toHaveProperty("nobody");
    });

    it("tells a friend the room of who shares it with friends, once their friends are known", async () => {
        const { dispatcher, socket, data, rooms } = world({ lookingIn: true }, people());
        await dispatcher.notifyMeInit(socket);
        data.friendUuids = new Set(["friends", "friendsOfOthers", "nobody"]);
        dispatcher.showPlacesNowSeen(socket);
        expect(rooms()).toEqual({ ...AT_FIRST, friends: true, friendsOfOthers: true });
    });

    it("tells everyone in a room of everyone in it, whatever they chose", async () => {
        const { dispatcher, socket, data, rooms, update } = world({ lookingIn: true, roomId: CAFE.playUri }, people());
        await dispatcher.notifyMeInit(socket);
        expect(rooms()).toEqual(AT_FIRST);
        data.lookingIn = undefined;
        dispatcher.showPlacesNowSeen(socket);
        expect(rooms()).toEqual(Object.fromEntries(people().map(({ uuid }) => [uuid, true])));

        // A stranger who goes to another room is a number again
        update("stranger", { playUri: LIBRARY });
        expect(rooms()).not.toHaveProperty("stranger");
        update("stranger", { playUri: CAFE.playUri });
        expect(rooms().stranger).toBe(true);
    });

    it("goes by a changed choice at once", async () => {
        const { dispatcher, socket, sent, rooms, update } = world({}, people());
        await dispatcher.notifyMeInit(socket);
        update("everyone", { sharing: shares("members", ["theirs"]) });
        update("member", { sharing: shares("nobody") });
        update("stranger", { sharing: shares("everyone", ["theirs"]) });
        update("blockedMe", { sharing: shares("members") });
        const now: Record<string, boolean> = { ...AT_FIRST, member: false, stranger: true, blockedMe: true };
        delete now.everyone;
        expect(rooms()).toEqual(now);
        expect(JSON.stringify(sent)).not.toContain('sharing":{');
    });

    it("lists everyone in a conversation, without the room of the ones who don't share it", async () => {
        const { dispatcher, socket, rooms } = world({}, people(), "bubble");
        await dispatcher.notifyMeInit(socket);
        expect(rooms()).toEqual({ ...AT_FIRST, stranger: false, friendsOfOthers: false, blockedMe: false });
    });
});
