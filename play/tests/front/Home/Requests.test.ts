import type { FriendsListAnswer } from "@workadventure/messages";
import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FriendsState } from "../../../src/front/Chat/Stores/FriendsStore";
import type { HomePerson } from "../../../src/front/Home/People";
import { homeSheetStore } from "../../../src/front/Home/HomeSheets";
import type { ChatRequests } from "../../../src/front/Home/Requests";
import {
    askToChat,
    askedToChatStore,
    contactRequests,
    contactRequestsStore,
    hasLink,
    ignoreRequest,
    refreshChatRequests,
} from "../../../src/front/Home/Requests";
import { homeToastStore } from "../../../src/front/Home/HomeToast";

const api = vi.hoisted(() => ({
    getChatRequests: vi.fn(),
    askToChat: vi.fn(),
    answerChatRequest: vi.fn(),
}));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../../../src/front/Chat/Utils", () => ({ openDirectChatRoom: vi.fn(), sendToDirectChat: vi.fn() }));
vi.mock("../../../src/front/Chat/Connection/waitForDirectRoom", () => ({ waitForDirectRoom: vi.fn() }));
vi.mock("../../../src/front/Home/PersonActions", () => ({ acceptFriend: vi.fn(), actOnFriend: vi.fn() }));
vi.mock("../../../src/front/Chat/Stores/FriendsStore", async () => {
    const { readable } = await import("svelte/store");
    return { friendsStore: readable({ status: "signedOut" }) };
});

const chat = (id: string, at: string): ChatRequests["incoming"][number] => ({
    id,
    uuid: `person-${id}`,
    name: id,
    text: "Hi",
    at,
    woka: [],
});
const waiting = (...incoming: ChatRequests["incoming"]): ChatRequests => ({
    incoming,
    asked: [],
    accepted: [],
    longest: 300,
});
const maha: HomePerson = {
    uuid: "maha",
    name: "Maha",
    woka: [],
    online: true,
    friend: false,
    known: false,
    reachable: false,
    invitable: false,
};

describe("contactRequests", () => {
    it("has friend and chat requests in one list, the newest first, without the ones answered here", () => {
        const friends = {
            status: "ready",
            list: {
                incoming: [
                    { uuid: "sara", name: "Sara", characterTextures: [], sharedWorld: "", at: "2026-12-23T09:00:00Z" },
                ],
            } as unknown as FriendsListAnswer,
        } as FriendsState;
        const chats = waiting(
            chat("early", "2026-12-23T08:00:00Z"),
            chat("late", "2026-12-23T10:00:00Z"),
            chat("done", "2026-12-23T11:00:00Z")
        );
        const list = contactRequests(friends, chats, new Set(["done"]));
        expect(list.map(({ key }) => key)).toEqual(["late", "friend-sara", "early"]);
        expect(list.every(({ person }) => !person.reachable)).toBe(true);
    });
});

describe("chat requests", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "info").mockImplementation(() => {});
        for (const call of Object.values(api)) call.mockReset();
        api.getChatRequests.mockResolvedValue(waiting());
        homeSheetStore.set(undefined);
    });

    it("knows who was asked, so nobody is asked twice", async () => {
        api.askToChat.mockResolvedValue({});
        api.getChatRequests.mockResolvedValue({
            incoming: [],
            asked: [{ id: "1", uuid: "maha", name: "Maha", text: "Hello", at: "2026-12-23T10:00:00Z" }],
        });
        expect(await askToChat(maha, "Hello")).toBe(true);
        expect(get(askedToChatStore).get("maha")).toMatchObject({ text: "Hello" });
    });

    it("shows their request when they had asked first", async () => {
        api.askToChat.mockRejectedValue(Object.assign(new Error("no"), { code: "asked_you" }));
        expect(await askToChat(maha, "Hello")).toBe(false);
        expect(get(homeSheetStore)).toEqual({ kind: "requests" });
    });

    it("keeps what is known when Orbit can't be reached", async () => {
        api.getChatRequests.mockResolvedValueOnce(waiting(chat("1", "2026-12-23T10:00:00Z")));
        await refreshChatRequests();
        api.getChatRequests.mockRejectedValueOnce(new Error("offline"));
        await refreshChatRequests();
        expect(get(contactRequestsStore)).toHaveLength(1);
    });

    it("ignores for real only once it can't be undone any more", async () => {
        api.answerChatRequest.mockResolvedValue({});
        api.getChatRequests.mockResolvedValue(waiting(chat("2", "2026-12-23T10:00:00Z")));
        await refreshChatRequests();

        ignoreRequest(get(contactRequestsStore)[0]);
        expect(get(contactRequestsStore)).toEqual([]);
        homeToastStore.act();
        expect(get(contactRequestsStore)).toHaveLength(1);
        expect(api.answerChatRequest).not.toHaveBeenCalled();

        ignoreRequest(get(contactRequestsStore)[0]);
        vi.advanceTimersByTime(10_000);
        expect(api.answerChatRequest).toHaveBeenCalledWith("2", "ignore");
    });
});

describe("hasLink", () => {
    it("sees an address while it is being typed, and leaves words alone", () => {
        for (const text of ["look at https://bit.example", "www.example.test", "come to example.com today"]) {
            expect([text, hasLink(text)]).toEqual([text, true]);
        }
        for (const text of ["hi.how are you", "at 10.30 tonight?", "write me at sara@example.com", "yes...no"]) {
            expect([text, hasLink(text)]).toEqual([text, false]);
        }
    });
});
