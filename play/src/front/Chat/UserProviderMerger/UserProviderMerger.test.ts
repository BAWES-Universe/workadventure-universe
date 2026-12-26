import { get, readable, writable } from "svelte/store";
import { AvailabilityStatus } from "@workadventure/messages";
import { describe, expect, it, vi } from "vitest";
import type { UserProviderInterface } from "../UserProvider/UserProviderInterface";
import type { PartialChatUser } from "../Connection/ChatConnection";
import { UserProviderMerger } from "./UserProviderMerger";

describe("UserProviderMerger", () => {
    it("should merge and sort users by room", () => {
        // Mock data
        const userProvider1: UserProviderInterface = {
            users: writable<PartialChatUser[]>([
                {
                    chatId: "1",
                    username: "Alice",
                    roomName: "Room1",
                    playUri: "playUri1",
                    availabilityStatus: writable(AvailabilityStatus.ONLINE),
                },
                {
                    chatId: "2",
                    username: "Bob",
                    roomName: "Room2",
                    playUri: "playUri2",
                    availabilityStatus: writable(AvailabilityStatus.ONLINE),
                },
                {
                    chatId: "5",
                    username: "Eve",
                    roomName: "Room1",
                    playUri: "playUri1",
                    availabilityStatus: writable(AvailabilityStatus.ONLINE),
                },
            ]),
            allUsers: readable([]),
            setFilter: () => {
                return Promise.resolve();
            },
        };

        const userProvider2: UserProviderInterface = {
            users: writable<PartialChatUser[]>([
                { chatId: "2", username: "Charlie", isAdmin: true },
                { chatId: "3", username: "Charlie" },
                { chatId: "4", username: "Dave" },
            ]),
            allUsers: readable([]),
            setFilter: () => {
                return Promise.resolve();
            },
        };

        const userProviderMerger = new UserProviderMerger([userProvider1, userProvider2]);

        // Get the merged and sorted users by room
        const usersByRoom = get(userProviderMerger.usersByRoomStore);

        // Expected result
        expect(usersByRoom?.get("playUri1")?.roomName).toBe("Room1");

        expect(get(usersByRoom.get("playUri1")?.users[0].availabilityStatus || writable())).toBe(
            AvailabilityStatus.ONLINE
        );

        expect(usersByRoom?.get("playUri1")?.users[1].username).toBe("Eve");
        expect(usersByRoom?.get(undefined)?.users[0].username).toBe("Charlie");

        expect(get(usersByRoom.get(undefined)?.users[0].availabilityStatus || writable())).toBe(
            AvailabilityStatus.UNCHANGED
        );
    });
    it("keeps each tab of the same account (clones) as a separate person", () => {
        const worldProvider: UserProviderInterface = {
            users: writable<PartialChatUser[]>([
                {
                    chatId: "@me:matrix",
                    uuid: "uuid-me",
                    username: "Me",
                    playUri: "playUri1",
                    roomName: "Room1",
                    spaceUserId: "space-1",
                },
                {
                    chatId: "@me:matrix",
                    uuid: "uuid-me",
                    username: "Me",
                    playUri: "playUri2",
                    roomName: "Room2",
                    spaceUserId: "space-2",
                },
                {
                    chatId: "@bob:matrix",
                    uuid: "uuid-bob",
                    username: "Bob",
                    playUri: "playUri1",
                    spaceUserId: "space-3",
                },
            ]),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
        };
        const chatProvider: UserProviderInterface = {
            users: writable<PartialChatUser[]>([
                { chatId: "@me:matrix", username: "Me", isAdmin: true },
                { chatId: "@bob:matrix", username: "Bob" },
            ]),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
        };

        const usersByRoom = get(new UserProviderMerger([worldProvider, chatProvider]).usersByRoomStore);

        const room1 = usersByRoom.get("playUri1")?.users ?? [];
        const room2 = usersByRoom.get("playUri2")?.users ?? [];
        expect(room1.map((user) => user.spaceUserId).sort()).toEqual(["space-1", "space-3"]);
        expect(room2.map((user) => user.spaceUserId)).toEqual(["space-2"]);
        // Chat-only data (no space user id) is merged into every clone.
        expect(room1.find((user) => user.spaceUserId === "space-1")?.isAdmin).toBe(true);
        expect(room2[0].isAdmin).toBe(true);
        expect(room2[0].chatId).toBe("@me:matrix");
        // Nobody ends up in the "disconnected" group.
        expect(usersByRoom.get(undefined)).toBeUndefined();
    });
});

describe("UserProviderMerger rooms kept from you", () => {
    it("keeps somebody in one in Universe when their chat account is merged in", () => {
        const provider = (users: PartialChatUser[]): UserProviderInterface => ({
            users: writable(users),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
        });
        const merger = new UserProviderMerger([
            provider([{ chatId: "1", username: "Amira", roomName: "Private room", playUri: "" }]),
            provider([{ chatId: "1", username: "Amira" }]),
        ]);
        const byRoom = get(merger.usersByRoomStore);

        expect(byRoom.get("")?.roomName).toBe("Private room");
        expect(byRoom.get(undefined)).toBeUndefined();
    });
});

describe("UserProviderMerger roles", () => {
    const provider = (users: PartialChatUser[]): UserProviderInterface => ({
        users: writable(users),
        allUsers: readable([]),
        setFilter: () => Promise.resolve(),
    });
    const service = { key: "customer-service", name: "Customer Service", color: "#38BDF8", visibleOnOthers: true };

    it("keeps the roles of a person even when another source knows them without roles", () => {
        const merger = new UserProviderMerger([
            provider([{ chatId: "@sara:chat", username: "Sara", roles: [service] }]),
            provider([{ chatId: "@sara:chat", username: "Sara", roles: [] }]),
        ]);
        const sara = [...get(merger.usersByRoomStore).values()][0].users[0];
        expect(sara.roles).toEqual([service]);
    });
});

describe("UserProviderMerger pictures", () => {
    const provider = (users: PartialChatUser[]): UserProviderInterface => ({
        users: writable(users),
        allUsers: readable([]),
        setFilter: () => Promise.resolve(),
    });
    const stored = readable<string | undefined>("stored-woka");
    const matrixAvatar = readable<string | undefined>("matrix-avatar");
    const live = readable<string | undefined>("live-woka");
    const away = (extra: Partial<PartialChatUser> = {}): PartialChatUser[] => [
        { chatId: "@ada:chat", username: "Ada", pictureStore: readable(undefined), storedWoka: stored, ...extra },
    ];
    const pictureOf = (merger: UserProviderMerger) =>
        get([...get(merger.usersByRoomStore).values()][0].users[0].pictureStore ?? readable(undefined));

    it("shows an away person's saved Woka before the picture their chat account carries", () => {
        const merger = new UserProviderMerger([
            provider(away()),
            provider([{ chatId: "@ada:chat", username: "Ada", pictureStore: matrixAvatar }]),
        ]);
        expect(pictureOf(merger)).toBe("stored-woka");
    });

    it("keeps the chat account's picture for someone with no saved Woka", () => {
        const merger = new UserProviderMerger([
            provider(away({ storedWoka: undefined })),
            provider([{ chatId: "@ada:chat", username: "Ada", pictureStore: matrixAvatar }]),
        ]);
        expect(pictureOf(merger)).toBe("matrix-avatar");
    });

    it("shows the live avatar when they are in the world", () => {
        const merger = new UserProviderMerger([
            provider(away()),
            provider([{ chatId: "@ada:chat", username: "Ada", pictureStore: matrixAvatar }]),
            provider([
                {
                    chatId: "@ada:chat",
                    username: "Ada",
                    pictureStore: live,
                    spaceUserId: "space-1",
                    playUri: "playUri1",
                    roomName: "Room1",
                },
            ]),
        ]);
        expect(pictureOf(merger)).toBe("live-woka");
    });

    it("gives a member who is away the account id Orbit sent, and keeps it when they are in the world", () => {
        const world: UserProviderInterface = {
            users: writable<PartialChatUser[]>([
                {
                    chatId: "@ada:chat",
                    uuid: "uuid-ada",
                    username: "Ada",
                    playUri: "playUri1",
                    spaceUserId: "playUri1_1",
                    availabilityStatus: writable(AvailabilityStatus.ONLINE),
                },
            ]),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
        };
        const members: UserProviderInterface = {
            users: writable<PartialChatUser[]>([
                { chatId: "@ada:chat", uuid: "uuid-ada", username: "Ada" },
                { chatId: "@bob:chat", uuid: "uuid-bob", username: "Bob" },
            ]),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
        };

        const byRoom = get(new UserProviderMerger([world, members]).usersByRoomStore);

        // Ada appears once, in her room, and Bob alone under "no room" with his account id.
        expect(byRoom.get("playUri1")?.users.map((user) => user.uuid)).toEqual(["uuid-ada"]);
        expect(byRoom.get(undefined)?.users.map((user) => [user.username, user.uuid])).toEqual([["Bob", "uuid-bob"]]);
    });
});

describe("UserProviderMerger names in Universe", () => {
    const provider = (users: PartialChatUser[]): UserProviderInterface => ({
        users: writable(users),
        allUsers: readable([]),
        setFilter: () => Promise.resolve(),
    });
    const onlyUser = (merger: UserProviderMerger) =>
        [...get(merger.usersByRoomStore).values()].flatMap((room) => room.users)[0];

    it("keeps the name the back office has apart from the chat account's, which was copied once", () => {
        const merger = new UserProviderMerger([
            provider([{ chatId: "@ada:chat", username: "Ada Lovelace", gameName: "Ada" }]),
            provider([{ chatId: "@ada:chat", username: "Ada Lovelace (account)" }]),
        ]);
        expect(onlyUser(merger).gameName).toBe("Ada");
    });

    it("takes the live name in the world over the back office's", () => {
        const merger = new UserProviderMerger([
            provider([{ chatId: "@ada:chat", username: "Ada", gameName: "Ada" }]),
            provider([{ chatId: "@ada:chat", username: "Ada (account)" }]),
            provider([{ chatId: "@ada:chat", username: "Countess", gameName: "Countess", spaceUserId: "space-1" }]),
        ]);
        expect(onlyUser(merger).gameName).toBe("Countess");
    });

    it("has no name in Universe for someone only the chat knows, and keeps their saved Woka for the chat to tell who the world covers", () => {
        const stored = readable<string | undefined>("stored-woka");
        const merger = new UserProviderMerger([
            provider([{ chatId: "@ada:chat", username: "Ada", storedWoka: stored }]),
            provider([{ chatId: "@bob:chat", username: "Bob (account)" }]),
        ]);
        const users = [...get(merger.usersByRoomStore).values()].flatMap((room) => room.users);
        expect(users.find((user) => user.chatId === "@bob:chat")?.gameName).toBeUndefined();
        expect(users.find((user) => user.chatId === "@ada:chat")?.storedWoka).toBe(stored);
    });

    it("asks the providers that keep a list to read it again, and leaves live ones alone", async () => {
        const refreshIfStale = vi.fn(() => Promise.resolve());
        const keeping: UserProviderInterface = {
            users: writable<PartialChatUser[]>([]),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
            refreshIfStale,
        };
        const live: UserProviderInterface = {
            users: writable<PartialChatUser[]>([]),
            allUsers: readable([]),
            setFilter: () => Promise.resolve(),
        };

        await new UserProviderMerger([live, keeping]).refreshStaleProviders();

        expect(refreshIfStale).toHaveBeenCalledOnce();
    });

    it("carries the 'On a call' label of a person through the merge (game #2004)", () => {
        const onACall = writable<boolean | undefined>(true);
        const merger = new UserProviderMerger([
            {
                users: writable<PartialChatUser[]>([
                    {
                        chatId: "@sara:matrix",
                        uuid: "uuid-sara",
                        username: "Sara",
                        roomName: "Room1",
                        playUri: "playUri1",
                        spaceUserId: "tab-1",
                        availabilityStatus: writable(AvailabilityStatus.ONLINE),
                        onACall,
                    },
                ]),
                allUsers: readable([]),
                setFilter: () => Promise.resolve(),
            },
            {
                users: writable<PartialChatUser[]>([{ chatId: "@sara:matrix", username: "Sara" }]),
                allUsers: readable([]),
                setFilter: () => Promise.resolve(),
            },
        ]);
        const sara = [...get(merger.usersByRoomStore).values()][0].users[0];
        expect(sara.onACall).toBeDefined();
        expect(get(sara.onACall ?? readable(undefined))).toBe(true);
        onACall.set(false);
        expect(get(sara.onACall ?? readable(undefined))).toBe(false);
    });

    it("merges everyone apart from what the search finds", () => {
        const olive: PartialChatUser = { chatId: "1", username: "Olive", roomName: "Room1", playUri: "playUri1" };
        const omar: PartialChatUser = { chatId: "2", username: "Omar", roomName: "Room1", playUri: "playUri1" };
        const merger = new UserProviderMerger([
            { users: readable([olive]), allUsers: readable([olive, omar]), setFilter: () => Promise.resolve() },
        ]);

        expect(get(merger.usersByRoomStore).get("playUri1")?.users).toHaveLength(1);
        expect(get(merger.allUsersByRoomStore).get("playUri1")?.users).toHaveLength(2);
    });
});
