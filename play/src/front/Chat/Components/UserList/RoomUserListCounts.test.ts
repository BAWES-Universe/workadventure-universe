import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable } from "svelte/store";
import { AvailabilityStatus, type ChatMember } from "@workadventure/messages";
import type { SpaceInterface, SpaceUserExtended } from "../../../Space/SpaceInterface";
import type { RoomConnection } from "../../../Connection/RoomConnection";

const HERE = "https://play.test/_/global/here.json";
const THERE = "https://play.test/_/global/there.json";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        getCurrentGameScene: () => ({
            roomUrl: "https://play.test/_/global/here.json",
            room: { isMatrixChatEnabled: false, roomName: "Here" },
            connection: { getSpaceUserId: () => "space-ann" },
        }),
    },
}));
// Nothing is remembered in this browser: every other question to its store gets no answer.
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: new Proxy(
        {},
        { get: (_store, name) => (name === "getLocalUser" || name === "getChatId" ? () => null : () => undefined) }
    ),
}));
vi.mock("../../Stores/PeopleCardReturnStore", () => ({ peopleCardReturn: { takeScrollRestore: () => false } }));
// One friend, Dot, who is in the other room.
vi.mock("../../Stores/FriendsStore", async () => {
    const { readable: store } = await import("svelte/store");
    const carl = { uuid: "dot", name: "Dot", characterTextures: [] };
    return {
        friendsEnabledStore: store(true),
        friendsPresenceUnavailableStore: store(false),
        friendsStore: store({ status: "ready", list: { friends: [carl], incoming: [], outgoing: [] } }),
        relationshipsStore: store(new Map([["dot", "friends"]])),
    };
});
vi.mock("./FriendActions", async () => {
    const { writable: store } = await import("svelte/store");
    return { friendNoticeStore: store(undefined) };
});
vi.mock("../../Stores/ChatPeopleLookup", () => ({
    currentChatPeople: () => undefined,
    requestChatPerson: () => undefined,
}));
// The rows and the footer have their own tests: what is measured here are the numbers above the rows.
vi.mock("./UserList.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("../InviteFooter.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./FriendsList.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./FriendRequests.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./FriendFaces.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./UniverseSearch.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("../../Stores/ChatUserWokaStore", async () => {
    const { readable: store } = await import("svelte/store");
    return {
        createWokaByChatIdStore: () => store(new Map()),
        createColourByChatIdStore: () => store(new Map()),
        personColour: () => undefined,
    };
});

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { chatSearchBarValue, peopleSectionsOpenStore } from "../../Stores/ChatStore";
import { AdminUserProvider } from "../../UserProvider/AdminUserProvider";
import { WorldUserProvider } from "../../UserProvider/WorldUserProvider";
import { UserProviderMerger } from "../../UserProviderMerger/UserProviderMerger";
import RoomUserList from "./RoomUserList.svelte";

function inWorld(name: string, playUri: string): SpaceUserExtended {
    const id = name.toLowerCase();
    return {
        uuid: id,
        chatID: id,
        name,
        playUri,
        roomName: playUri === HERE ? "Here" : playUri ? "There" : "",
        tags: [],
        spaceUserId: `space-${id}`,
        availabilityStatus: AvailabilityStatus.ONLINE,
        reactiveUser: { availabilityStatus: readable(AvailabilityStatus.ONLINE) },
        pictureStore: readable(undefined),
    } as unknown as SpaceUserExtended;
}

function member(name: string): ChatMember {
    return {
        uuid: name.toLowerCase(),
        chatId: name.toLowerCase(),
        wokaName: name,
        tags: [],
        characterTextures: [],
    } as unknown as ChatMember;
}

// The back office searches names on the server, and gives only the first few of them: Zed is found only by a search.
const FIRST_MEMBERS = [member("Olive"), member("Omar")];
const ALL_MEMBERS = [...FIRST_MEMBERS, member("Zed")];

async function settle() {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
}

describe("the People tab's counts while searching", () => {
    let target: HTMLElement | undefined;
    let shown: RoomUserList | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        shown?.$destroy();
        target?.remove();
        chatSearchBarValue.set("");
    });

    const text = (testId: string) =>
        target?.querySelector(`[data-testid=${testId}]`)?.textContent?.replace(/\s+/g, " ").trim();

    it("stay as they are, whoever the search finds", async () => {
        const world = new WorldUserProvider({
            usersStore: writable(
                new Map(
                    [inWorld("Ann", HERE), inWorld("Bob", HERE), inWorld("Cat", THERE), inWorld("Dot", THERE)].map(
                        (user) => [user.spaceUserId, user]
                    )
                )
            ),
        } as unknown as SpaceInterface);
        const members = new AdminUserProvider({
            queryChatMembers: (search: string) =>
                Promise.resolve({
                    members: search
                        ? ALL_MEMBERS.filter((m) => m.wokaName?.toLowerCase().includes(search.toLowerCase()))
                        : FIRST_MEMBERS,
                }),
        } as unknown as RoomConnection);
        const merger = new UserProviderMerger([world, members]);
        peopleSectionsOpenStore.set({ ...get(peopleSectionsOpenStore), elsewhere: false, offline: false });

        target = document.createElement("div");
        document.body.appendChild(target);
        shown = new RoomUserList({ target, props: { userProviderMerger: merger } });
        const search = async (value: string) => {
            chatSearchBarValue.set(value);
            await merger.setFilter(value);
            await settle();
        };
        const counts = () => [
            text("peopleHereTitle"),
            text("peopleElsewhereToggle"),
            text("peopleOfflineToggle"),
            text("peopleChipCount-friends"),
        ];
        await settle();
        const before = counts();
        expect(before).toEqual(["Here 2 people", "Elsewhere in this world 2", "Offline members 2", "1"]);

        // One found in each section: every number stays.
        await search("a");
        expect(counts()).toEqual(["Here 2 people", "Elsewhere in this world 2", "Offline members 2", "1"]);

        // A member the first answer didn't have is still found, and still doesn't move the count.
        await search("zed");
        expect(counts()).toEqual([undefined, undefined, "Offline members 2", "1"]);

        await search("");
        expect(counts()).toEqual(before);
    });

    it("lists people in rooms kept from you as just Online, not under one room as if together", async () => {
        const users = [inWorld("Ann", HERE), inWorld("Cat", THERE), inWorld("Eve", ""), inWorld("Fay", "")];
        const world = new WorldUserProvider({
            usersStore: writable(new Map(users.map((user) => [user.spaceUserId, user]))),
        } as unknown as SpaceInterface);
        peopleSectionsOpenStore.set({ ...get(peopleSectionsOpenStore), elsewhere: true, online: true });

        target = document.createElement("div");
        document.body.appendChild(target);
        shown = new RoomUserList({ target, props: { userProviderMerger: new UserProviderMerger([world]) } });
        await settle();

        expect(text("peopleElsewhereToggle")).toBe("Elsewhere in this world 1");
        expect(text("peopleOnlineToggle")).toBe("Online 2");
        expect(text("peopleElsewhere")).toContain("There");
        // No heading for a room, and nothing under Online but its own title (the rows have their own tests)
        expect(text("peopleOnline")).toBe("Online 2");
    });
});
