import { AvailabilityStatus } from "@workadventure/messages";
import type { Friend, FriendsListAnswer } from "@workadventure/messages";
import { readable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { ChatUser } from "../../../src/front/Chat/Connection/ChatConnection";
import type { FriendsState } from "../../../src/front/Chat/Stores/FriendsStore";
import type { LiveNow, LivePerson } from "../../../src/front/Home/LivePlaces";
import type { HomePeopleContext } from "../../../src/front/Home/People";
import { peopleAround, peopleNamed } from "../../../src/front/Home/People";
import type { UsersByRoom } from "../../../src/front/Chat/UserProviderMerger/UserProviderMerger";

vi.mock("../../../src/front/Chat/Components/UserList/PersonNavigation", () => ({}));
vi.mock("../../../src/front/Chat/Components/Room/DirectChat/PartnerActions", () => ({}));
vi.mock("../../../src/front/Chat/Stores/ProfileMemory", () => ({ profileMemory: () => new Map() }));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({ botApiService: {} }));
vi.mock("../../../src/front/Stores/ExploreStore", async () => {
    const { readable } = await import("svelte/store");
    return { exploreStore: readable({}) };
});
vi.mock("../../../src/front/Stores/WhoIsHereStore", async () => {
    const { readable } = await import("svelte/store");
    return { whoIsHereStore: readable({}), usersByRoomStore: readable(undefined) };
});
vi.mock("../../../src/front/Home/HomePlace", async () => {
    const { readable } = await import("svelte/store");
    return { homePlaceStore: readable(undefined) };
});
vi.mock("../../../src/front/Chat/Stores/FriendsStore", async () => {
    const { readable } = await import("svelte/store");
    return { friendsStore: readable({ status: "signedOut" }) };
});
vi.mock("../../../src/front/Connection/LocalUserStore", () => ({ localUserStore: { getLocalUser: () => null } }));

const HALL = "https://play.test/@/olive/main/hall";

function inWorld(uuid: string, change: Partial<ChatUser> = {}): ChatUser {
    return {
        chatId: `@${uuid}:test`,
        uuid,
        username: uuid,
        avatarUrl: undefined,
        roomName: "Hall",
        playUri: HALL,
        color: undefined,
        pictureStore: readable(undefined),
        availabilityStatus: readable(AvailabilityStatus.ONLINE),
        spaceUserId: undefined,
        ...change,
    } as ChatUser;
}

function inRooms(users: ChatUser[], away: ChatUser[] = []): UsersByRoom {
    return new Map([
        [HALL, { roomName: "Hall", users }],
        [undefined, { roomName: undefined, users: away }],
    ]) as UsersByRoom;
}

function live(uuid: string, change: Partial<LivePerson> = {}): LivePerson {
    return {
        uuid,
        name: uuid,
        woka: [],
        status: "online",
        friend: false,
        known: false,
        reachable: false,
        invitable: false,
        ...change,
    } as LivePerson;
}

function liveNow(people: LivePerson[]): LiveNow {
    return {
        known: true,
        whereIs: new Map(),
        places: [{ url: "https://play.test/@/makers/club/shed", name: "Shed", count: people.length, people }],
    };
}

function friends(list: Partial<FriendsListAnswer>): FriendsState {
    return { status: "ready", list: { friends: [], incoming: [], outgoing: [], blocked: [], ...list } } as FriendsState;
}

const friend = (uuid: string): Friend =>
    ({ uuid, name: uuid, chatId: `@${uuid}:test`, characterTextures: [], presence: undefined } as unknown as Friend);

const nobody: HomePeopleContext = {
    me: "me",
    byRoom: undefined,
    live: { known: true, places: [], whereIs: new Map() },
    friends: friends({}),
};

describe("peopleAround", () => {
    it("lets members of one world write to each other, and asks a stranger there first", () => {
        const { online } = peopleAround({
            ...nobody,
            byRoom: inRooms([
                inWorld("me", { isMember: true }),
                inWorld("dana", { isMember: true }),
                inWorld("visitor"),
            ]),
        });
        expect(online.map(({ uuid, reachable }) => [uuid, reachable])).toEqual([
            ["dana", true],
            ["visitor", false],
        ]);
    });

    it("asks everyone first in a world this person only visits", () => {
        const { online } = peopleAround({
            ...nobody,
            byRoom: inRooms([inWorld("me"), inWorld("dana", { isMember: true })]),
        });
        expect(online.map(({ reachable }) => reachable)).toEqual([false]);
    });

    it("knows who shares a universe with you, as the server says", () => {
        const { online } = peopleAround({
            ...nobody,
            byRoom: inRooms([inWorld("me"), inWorld("dana", { sharesUniverse: true }), inWorld("visitor")]),
        });
        expect(online.map(({ uuid, known, reachable, invitable }) => [uuid, known, reachable, invitable])).toEqual([
            ["dana", true, true, true],
            ["visitor", false, false, false],
        ]);
    });

    it("takes Orbit's word for who may be written to over sharing a universe", () => {
        const { online } = peopleAround({
            ...nobody,
            byRoom: inRooms([inWorld("me"), inWorld("dana", { sharesUniverse: true })]),
            live: liveNow([live("dana", { known: true })]),
        });
        expect(online).toMatchObject([{ uuid: "dana", known: true, reachable: false, invitable: false }]);
    });

    it("lists members who are away, and no stranger who is", () => {
        const { offline } = peopleAround({
            ...nobody,
            byRoom: inRooms(
                [inWorld("me", { isMember: true })],
                [inWorld("dana", { isMember: true }), inWorld("visitor")]
            ),
        });
        expect(offline.map(({ uuid }) => uuid)).toEqual(["dana"]);
    });

    it("leaves out yourself, Bricks and who you blocked", () => {
        const { online, offline } = peopleAround({
            ...nobody,
            byRoom: inRooms([inWorld("me", { isMember: true }), inWorld("helper", { isBot: true }), inWorld("rude")]),
            live: liveNow([live("rude")]),
            friends: friends({ blocked: [{ uuid: "rude", name: "rude" }] as FriendsListAnswer["blocked"] }),
        });
        expect([...online, ...offline]).toEqual([]);
    });

    it("has one entry a person, with what every list knows of them, friends first", () => {
        const { online } = peopleAround({
            ...nobody,
            live: liveNow([live("amal"), live("zain", { known: true, reachable: true, invitable: true })]),
            friends: friends({ friends: [friend("zain")] }),
        });
        expect(online.map(({ uuid }) => uuid)).toEqual(["zain", "amal"]);
        expect(online[0]).toMatchObject({
            friend: true,
            reachable: true,
            chatId: "@zain:test",
            place: { name: "Shed" },
        });
    });

    it("asks nobody first where nothing knows about friends and universes", () => {
        const { online } = peopleAround({
            me: "me",
            byRoom: inRooms([inWorld("me"), inWorld("visitor")]),
            live: { known: false, places: [], whereIs: new Map() },
            friends: { status: "signedOut" } as FriendsState,
        });
        expect(online.map(({ reachable }) => reachable)).toEqual([true]);
    });
});

describe("peopleNamed", () => {
    const people = peopleAround({ ...nobody, live: liveNow([live("Sara Noor"), live("Noora"), live("Omar")]) });

    it("finds a name by the start of any of its words", () => {
        expect(peopleNamed(people, " noo ").map(({ name }) => name)).toEqual(["Noora", "Sara Noor"]);
        expect(peopleNamed(people, "ara")).toEqual([]);
        expect(peopleNamed(people, "NOÓ").map(({ name }) => name)).toEqual(["Noora", "Sara Noor"]);
        expect(peopleNamed(people, "  ")).toEqual([]);
    });

    it("finds an Arabic name however its letters are written", () => {
        const people = peopleAround({ ...nobody, live: liveNow([live("أحمد"), live("سارة")]) });
        expect(peopleNamed(people, "احمد").map(({ name }) => name)).toEqual(["أحمد"]);
        expect(peopleNamed(people, "ساره").map(({ name }) => name)).toEqual(["سارة"]);
    });
});
