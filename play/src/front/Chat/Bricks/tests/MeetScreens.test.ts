import { tick } from "svelte";
import type { Writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Who is Lina?" and "Ask to meet" (approved mock steps 15 to 18): the profile card under the answer, the send card's
 * Edit, what the asked person sees, and the words at the start of the new chat.
 */
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
const game = vi.hoisted(() => ({
    runFriendAction: vi.fn<(uuid: string, name: string, action: string) => Promise<boolean>>(),
    openChatWithFriend: vi.fn<(uuid: string) => Promise<boolean>>(),
    getProfileCard: vi.fn<(uuid: string) => Promise<unknown>>(),
    notice: "Too many tries just now. Wait a moment.",
    openBrickChat: vi.fn<(brickId: string) => Promise<unknown>>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../Components/UserList/FriendActions", async () => {
    const store = await import("svelte/store");
    return { runFriendAction: game.runFriendAction, friendNoticeStore: store.readable(game.notice) };
});
vi.mock("../MeetActions", () => ({
    openChatWithFriend: game.openChatWithFriend,
    friendOf: (state: { list?: { friends: { uuid: string }[] } }, uuid: string) =>
        state.list?.friends.find((friend) => friend.uuid === uuid),
}));
vi.mock("../../Stores/FriendsStore", async () => {
    const store = await import("svelte/store");
    const friendsStore = store.writable({ status: "signedOut" });
    return {
        friendsStore,
        relationshipsStore: store.derived(
            friendsStore,
            (state) =>
                new Map(
                    ((state as { list?: { outgoing: { uuid: string }[] } }).list?.outgoing ?? []).map((one) => [
                        one.uuid,
                        "request_sent",
                    ])
                )
        ),
    };
});
vi.mock("../../Stores/ChatStore", async () => {
    const store = await import("svelte/store");
    return { bricksPageOpenStore: store.writable(true) };
});
vi.mock("../../Stores/StoredWokaStore", async () => {
    const store = await import("svelte/store");
    return { storedWokaStore: () => store.readable<string | undefined>(undefined) };
});
vi.mock("../../Connection/Matrix/MatrixChatConnection", () => ({ defaultWoka: "woka.png", defaultColor: "#000" }));
vi.mock("../../LinkPreview/ProfileLinks", () => ({
    MAX_PROFILE_LINKS: 5,
    openProfileLinkHere: () => false,
    profileLinksOpeningHere: () => Promise.resolve([]),
}));
vi.mock("../BrickChat", () => ({ openBrickChat: game.openBrickChat }));
vi.mock("../MyBricksStore", async () => {
    const store = await import("svelte/store");
    return { myBricksStore: store.readable([{ id: "mine", name: "Brick", isDefault: true }]) };
});

import { get, writable } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { friendsStore } from "../../Stores/FriendsStore";
import BotAskCard from "../../Components/Bots/BotAskCard.svelte";
import type { BotAsk } from "../../Bots/BotAsk";
import BrickPeople from "../BrickPeople.svelte";
import FriendHello from "../FriendHello.svelte";
import MeetRequests from "../MeetRequests.svelte";
import { meetNeedsYouRows } from "../MeetNeedsYou";
import { pickedMeetRequest, unopenedChatsStore } from "../MeetStores";
import type { PersonProfile } from "../Meet";

const friends = friendsStore as unknown as Writable<unknown>;
const HELLO = "Hi Lina, I'm Adam. We're both in Sunset Studio.";

type Piece = { $destroy: () => void };
const pieces: Piece[] = [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function show(Component: new (options: any) => Piece, props: Record<string, unknown>) {
    const target = document.body.appendChild(document.createElement("div"));
    pieces.push(new Component({ target, props }));
    return target;
}
const by = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = async () => {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};

const lina = (over: Partial<PersonProfile> = {}): PersonProfile => ({
    uuid: "uuid-lina",
    name: "Lina",
    look: [],
    sharedWorld: "Sunset Studio",
    bio: "Lighting designer.",
    links: [],
    places: ["Harbour Hall"],
    relationship: "none",
    canAsk: true,
    ...over,
});

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});
beforeEach(() => {
    vi.clearAllMocks();
    game.runFriendAction.mockResolvedValue(true);
    game.openChatWithFriend.mockResolvedValue(true);
    unopenedChatsStore.set(new Map());
    pickedMeetRequest.set(undefined);
    game.getProfileCard.mockResolvedValue({ bio: "I build café rooms.", links: [], stamps: [] });
    game.openBrickChat.mockResolvedValue(undefined);
    friends.set({ status: "signedOut" });
});
afterEach(() => {
    pieces.splice(0).forEach((piece) => piece.$destroy());
    document.body.innerHTML = "";
});

describe("the profile under the answer", () => {
    it('offers "Say yes" when they asked first, and says why when it did not go through', async () => {
        const onAccept = vi.fn(() =>
            Promise.resolve<{ problem?: string } | undefined>({ problem: "That did not work." })
        );
        const person = lina({ relationship: "request_received", canAsk: false });
        const target = show(BrickPeople, { people: [person], onAsk: vi.fn(), onMessage: vi.fn(), onAccept });
        expect(target.textContent).toContain("Lina asked to be your friend");
        by("brickPersonSayYes")?.click();
        await settle();
        expect(onAccept).toHaveBeenCalledWith(person);
        expect(target.textContent).toContain("That did not work.");
        expect((by("brickPersonSayYes") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows what they share and asks to meet with one tap", async () => {
        const onAsk = vi.fn(() => Promise.resolve());
        const target = show(BrickPeople, { people: [lina()], onAsk, onMessage: vi.fn(), onAccept: vi.fn() });
        expect(target.textContent).toContain("Also in Sunset Studio");
        expect(target.textContent).toContain("Lighting designer.");
        expect(target.textContent).toContain("Harbour Hall");
        by("brickPersonAsk")?.click();
        await settle();
        expect(onAsk).toHaveBeenCalledWith(lina());
        expect((by("brickPersonAsk") as HTMLButtonElement).disabled).toBe(true);
    });

    it("never offers to ask someone who takes no requests, or a friend", () => {
        const closed = show(BrickPeople, {
            people: [lina({ canAsk: false })],
            onAsk: vi.fn(),
            onMessage: vi.fn(),
            onAccept: vi.fn(),
        });
        expect(closed.textContent).toContain("Lina isn't taking friend requests.");
        expect(by("brickPersonAsk")).toBeNull();
        pieces.splice(0).forEach((piece) => piece.$destroy());
        document.body.innerHTML = "";
        show(BrickPeople, {
            people: [lina({ relationship: "friends" })],
            onAsk: vi.fn(),
            onMessage: vi.fn(),
            onAccept: vi.fn(),
        });
        expect(by("brickPersonAsk")).toBeNull();
        expect(by("brickPersonMessage")).not.toBeNull();
    });
});

const NOW = Date.now();
const sendCard = (over: Partial<BotAsk> = {}): BotAsk => ({
    id: "act_1",
    revision: 1,
    title: "Send this to Lina?",
    lines: [{ text: HELLO }, { text: "Lina sees only these words and your profile." }],
    options: [
        { id: "approve", label: "Send" },
        { id: "decline", label: "Don't send" },
    ],
    everyTime: true,
    unfolded: true,
    meet: { uuid: "uuid-lina", name: "Lina", hello: HELLO },
    expiresAt: NOW + 600_000,
    waitMinutes: 10,
    ...over,
});

describe("a profile card that is older than the friends list", () => {
    const show1 = (over: Partial<PersonProfile>, extra: Record<string, unknown> = {}) =>
        show(BrickPeople, { people: [lina(over)], onAsk: vi.fn(), onMessage: vi.fn(), onAccept: vi.fn(), ...extra });

    const emptyList = { friends: [], incoming: [], outgoing: [], blocked: [] };

    it('reads "Request sent" from the list, also on a card written before you asked', async () => {
        // As after a reload: nothing but the card and the list, which keeps a request also when they block you
        friends.set({ status: "ready", list: { ...emptyList, outgoing: [{ uuid: "uuid-lina" }] } });
        const target = show1({ relationship: "none", canAsk: true });
        await tick();
        expect(target.textContent).toContain("Request sent");
        expect(by("brickPersonAsk")).toBeNull();
    });

    it("offers to ask again once a loaded list no longer has your request", async () => {
        const target = show1({ relationship: "request_sent", canAsk: false });
        expect(target.textContent).toContain("Request sent");
        friends.set({ status: "ready", list: emptyList });
        await tick();
        expect(by("brickPersonAsk")).not.toBeNull();
    });

    it("drops a friendship only when a loaded list no longer has it", async () => {
        show1({ relationship: "friends", canAsk: false });
        friends.set({ status: "failed", list: emptyList });
        await tick();
        expect(by("brickPersonMessage")).not.toBeNull();
        friends.set({ status: "ready", list: emptyList });
        await tick();
        expect(by("brickPersonMessage")).toBeNull();
        expect(by("brickPersonAsk")).not.toBeNull();
    });

    it('takes "Say yes" away once saying it finds the request taken back', async () => {
        const onAccept = vi.fn(() => Promise.resolve({ problem: "Gone", withdrawn: true }));
        show(BrickPeople, {
            people: [lina({ relationship: "request_received", canAsk: false })],
            onAsk: vi.fn(),
            onMessage: vi.fn(),
            onAccept,
        });
        by("brickPersonSayYes")?.click();
        await settle();
        expect(by("brickPersonSayYes")).toBeNull();
        expect(by("brickPersonAsk")).not.toBeNull();
    });

    it('keeps "Message" after a yes that went through, though the list has not caught up', async () => {
        const onMessage = vi.fn();
        show(BrickPeople, {
            people: [lina({ relationship: "request_received", canAsk: false })],
            onAsk: vi.fn(),
            onMessage,
            onAccept: vi.fn(() => Promise.resolve(undefined)),
        });
        by("brickPersonSayYes")?.click();
        await settle();
        expect(by("brickPersonSayYes")).toBeNull();
        by("brickPersonMessage")?.click();
        expect(onMessage).toHaveBeenCalled();
    });

    it('still offers "Say yes" when saying it failed outright', async () => {
        vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
        show(BrickPeople, {
            people: [lina({ relationship: "request_received", canAsk: false })],
            onAsk: vi.fn(),
            onMessage: vi.fn(),
            onAccept: vi.fn(() => Promise.reject(new Error("down"))),
        });
        by("brickPersonSayYes")?.click();
        await settle();
        expect(by("brickPersonSayYes")).not.toBeNull();
        expect(by("brickPersonMessage")).toBeNull();
    });

    it("holds steady while the list is read again", async () => {
        friends.set({ status: "ready", list: emptyList });
        show1({ relationship: "friends", canAsk: false });
        await tick();
        friends.set({ status: "loading", list: emptyList });
        await tick();
        expect(by("brickPersonMessage")).toBeNull();
        expect(by("brickPersonAsk")).not.toBeNull();
    });

    it('keeps "Say yes" for a request no list shows any more', async () => {
        show1({ relationship: "request_received", canAsk: false });
        friends.set({ status: "ready", list: { friends: [], incoming: [], outgoing: [], blocked: [] } });
        await tick();
        expect(by("brickPersonSayYes")).not.toBeNull();
    });

    it("draws repeated places and links, and goes when its answer is deleted", async () => {
        const deleted = writable(false);
        const link = { label: "Site", url: "https://lina.example" };
        const target = show1({ places: ["Lobby", "Lobby"], links: [link, link] }, { deleted });
        expect(target.querySelectorAll("a.chip")).toHaveLength(2);
        deleted.set(true);
        await tick();
        expect(by("brickPersonAsk")).toBeNull();
    });
});

describe("the send card", () => {
    it("shows an Arabic heading and close action on a docked request", () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            const target = show(BotAskCard, { ask: sendCard(), botName: "بريك", now: NOW, docked: true });
            expect(target.textContent).toContain("يحتاج بريك إلى ردّك");
            expect(target.querySelector('button[aria-label="إغلاق دون تنفيذ أي إجراء"]')).not.toBeNull();
        } finally {
            setLocale("en-US");
        }
    });

    it("offers Send, Edit and Don't send, and sends edited words as a new card, never itself", async () => {
        const onTap = vi.fn(() => Promise.resolve(true));
        const onEditMeet = vi.fn(() => Promise.resolve(true));
        const target = show(BotAskCard, { ask: sendCard(), botName: "Brick", now: NOW, onTap, onEditMeet });
        const buttons = () => [...target.querySelectorAll("button")].map((button) => button.textContent?.trim());
        expect(buttons()).toEqual(["Send", "Edit", "Don't send"]);
        expect(target.textContent).not.toContain("every time");

        by("botAskMeetEdit")?.click();
        await tick();
        expect(buttons()).toEqual(["Done", "Cancel"]);
        const draft = by("botAskMeetDraft") as HTMLTextAreaElement;
        expect(draft.value).toBe(HELLO);
        draft.value = "  Hi Lina,\nit's Adam.  ";
        draft.dispatchEvent(new Event("input"));
        await tick();
        by("botAskMeetSave")?.click();
        await settle();
        expect(onEditMeet).toHaveBeenCalledWith({ uuid: "uuid-lina", name: "Lina", hello: "Hi Lina, it's Adam." });
        expect(onTap).not.toHaveBeenCalled();
    });

    it("counts an emoji as one character, and keeps a note that is too long without saving it", async () => {
        const onEditMeet = vi.fn(() => Promise.resolve(true));
        show(BotAskCard, { ask: sendCard(), botName: "Brick", now: NOW, onTap: vi.fn(), onEditMeet });
        by("botAskMeetEdit")?.click();
        await tick();
        const draft = by("botAskMeetDraft") as HTMLTextAreaElement;
        const save = by("botAskMeetSave") as HTMLButtonElement;
        const full = "x".repeat(299) + "\u{1F600}";
        draft.value = full;
        draft.dispatchEvent(new Event("input"));
        await tick();
        expect(save.disabled).toBe(false);
        expect(by("botAskMeetOver")).toBeNull();
        draft.value = `${full}y`;
        draft.dispatchEvent(new Event("input"));
        await tick();
        expect(draft.value).toBe(`${full}y`);
        expect(save.disabled).toBe(true);
        expect(by("botAskMeetOver")?.textContent).toBe("301/300");
    });

    it("lets the person save again when no new card follows", async () => {
        vi.useFakeTimers();
        const onEditMeet = vi.fn(() => Promise.resolve(true));
        show(BotAskCard, { ask: sendCard(), botName: "Brick", now: NOW, onTap: vi.fn(), onEditMeet });
        by("botAskMeetEdit")?.click();
        await tick();
        const draft = by("botAskMeetDraft") as HTMLTextAreaElement;
        draft.value = "New words";
        draft.dispatchEvent(new Event("input"));
        await tick();
        by("botAskMeetSave")?.click();
        await vi.advanceTimersByTimeAsync(0);
        expect((by("botAskMeetSave") as HTMLButtonElement).disabled).toBe(true);
        await vi.advanceTimersByTimeAsync(10_000);
        expect((by("botAskMeetSave") as HTMLButtonElement).disabled).toBe(false);
        vi.useRealTimers();
    });

    it("says when they said yes, and opens the chat", () => {
        const onOpenFriend = vi.fn();
        const sent = sendCard({ answer: { option: "approve", result: "Sent to Lina." } });
        show(BotAskCard, { ask: sent, botName: "Brick", now: NOW, friendUuids: new Set<string>() });
        expect(by("botAskMeetYes")).toBeNull();
        pieces.splice(0).forEach((piece) => piece.$destroy());
        document.body.innerHTML = "";
        show(BotAskCard, { ask: sent, botName: "Brick", now: NOW, friendUuids: new Set(["uuid-lina"]), onOpenFriend });
        expect(by("botAskMeetYes")?.textContent).toContain("Lina said yes. You are friends now.");
        by("botAskMeetYes")?.querySelector("button")?.click();
        expect(onOpenFriend).toHaveBeenCalledWith("uuid-lina");
    });
});

const adam = {
    uuid: "uuid-adam",
    name: "Adam",
    chatId: "",
    characterTextures: [],
    sharedWorld: "Sunset Studio",
    at: "2026-12-22T10:00:00.000Z",
    reason: HELLO,
};
const listWith = (incoming: unknown[]) => ({
    status: "ready",
    list: { friends: [], incoming, outgoing: [], blocked: [] },
});

describe("what the asked person sees", () => {
    it("never lets a second tap reach the next person, and says why a tap did not go through", async () => {
        const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        const sara = { ...adam, uuid: "uuid-sara", name: "Sara" };
        friends.set(listWith([adam, sara]));
        const target = show(MeetRequests, {});
        by("meetBlock")?.click();
        await settle();
        // Sara takes Adam's place before the list has reloaded, and the block is still said
        expect(target.textContent).toContain("Sara would like to meet you");
        expect(by("meetBlocked")?.textContent).toContain("Adam can't ask you again");
        by("meetBlock")?.click();
        await settle();
        expect(game.runFriendAction).toHaveBeenCalledTimes(1);
        clock.mockReturnValue(1_000_600);
        game.runFriendAction.mockResolvedValue(false);
        by("meetSayYes")?.click();
        await settle();
        expect(game.runFriendAction).toHaveBeenLastCalledWith("uuid-sara", "Sara", "accept");
        expect(by("meetProblem")?.textContent).toContain(game.notice);
        expect(target.textContent).toContain("Sara would like to meet you");
        // Adam asks again later: a new request is shown, though his first was answered here
        friends.set(listWith([{ ...adam, at: "2026-12-23T10:00:00.000Z" }]));
        await settle();
        expect(target.textContent).toContain("Adam would like to meet you");
        clock.mockRestore();
    });

    it("shows a request again when it left the list and came back with the same date", async () => {
        const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        friends.set(listWith([adam]));
        const target = show(MeetRequests, {});
        await settle();
        by("meetBlock")?.click();
        await settle();
        expect(by("meetRequest")).toBeNull();
        friends.set(listWith([]));
        await settle();
        friends.set(listWith([adam]));
        await settle();
        expect(target.textContent).toContain("Adam would like to meet you");
        clock.mockRestore();
    });

    it("ignores a tap the moment the same person's new request takes the card", async () => {
        const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
        friends.set(listWith([adam]));
        show(MeetRequests, {});
        await settle();
        friends.set(listWith([{ ...adam, at: "2026-12-23T10:00:00.000Z" }]));
        await settle();
        by("meetBlock")?.click();
        await settle();
        expect(game.runFriendAction).not.toHaveBeenCalled();
        clock.mockReturnValue(1_000_600);
        by("meetBlock")?.click();
        await settle();
        expect(game.runFriendAction).toHaveBeenCalledTimes(1);
        clock.mockRestore();
    });

    it("keeps a way into each chat that could not be opened after Say yes, also after leaving", async () => {
        friends.set(listWith([adam]));
        game.openChatWithFriend.mockResolvedValueOnce(false);
        // As the list reads once the yes went through: a friend, with no chat to open yet
        game.runFriendAction.mockImplementationOnce(() => {
            friends.set({ status: "ready", list: { ...listWith([]).list, friends: [adam] } });
            return Promise.resolve(true);
        });
        show(MeetRequests, {});
        by("meetSayYes")?.click();
        await settle();
        expect(by("meetOpenChat")?.textContent).toContain("Adam");
        expect(by("meetOpenChat")?.textContent).toContain("You are friends now.");

        // Shown again when the chat is opened again, and it waits while it tries
        pieces.pop()?.$destroy();
        document.body.innerHTML = "";
        let opened!: (value: boolean) => void;
        game.openChatWithFriend.mockReturnValueOnce(
            new Promise((resolve) => {
                opened = resolve;
            })
        );
        show(MeetRequests, {});
        by("meetOpenChat")?.querySelector("button")?.click();
        await tick();
        expect(by("meetOpenChat")?.querySelector("button")?.disabled).toBe(true);
        opened(true);
        await settle();
        expect(by("meetOpenChat")).toBeNull();
    });

    it("never shows one person's refusal under the next person's request", async () => {
        const sara = { ...adam, uuid: "uuid-sara", name: "Sara" };
        friends.set(listWith([adam]));
        show(MeetRequests, {});
        game.runFriendAction.mockImplementationOnce(() => {
            friends.set(listWith([sara]));
            return Promise.resolve(false);
        });
        by("meetSayYes")?.click();
        await settle();
        expect(by("meetRequest")?.textContent).toContain("Sara would like to meet you");
        expect(by("meetProblem")).toBeNull();
    });

    it("shows their words, and nothing opens until Say yes", async () => {
        friends.set(listWith([adam]));
        const target = show(MeetRequests, {});
        expect(target.textContent).toContain("Adam would like to meet you");
        expect(target.textContent).toContain("Adam's own words:");
        expect(target.textContent).toContain(HELLO);
        expect(game.getProfileCard).not.toHaveBeenCalled();
        by("meetProfile")?.click();
        await settle();
        expect(target.textContent).toContain("I build café rooms.");
        expect(by("meetProfile")?.textContent?.trim()).toBe("Hide profile");
        by("meetSayYes")?.click();
        await settle();
        expect(game.runFriendAction).toHaveBeenCalledWith("uuid-adam", "Adam", "accept");
        expect(game.openChatWithFriend).toHaveBeenCalledWith("uuid-adam");
    });

    it("says Block tells them nothing, and draws no card for a plain request", async () => {
        friends.set(listWith([adam]));
        show(MeetRequests, {});
        game.runFriendAction.mockImplementation(() => {
            friends.set(listWith([]));
            return Promise.resolve(true);
        });
        by("meetBlock")?.click();
        await settle();
        expect(by("meetBlocked")?.textContent).toContain("Adam can't ask you again, and isn't told.");
        pieces.splice(0).forEach((piece) => piece.$destroy());
        document.body.innerHTML = "";
        friends.set(listWith([{ ...adam, reason: "" }]));
        show(MeetRequests, {});
        expect(by("meetRequest")).toBeNull();
    });

    it("waits under Needs you, and opens the Brick chat where the card is", () => {
        friends.set(listWith([adam]));
        const rows = get(meetNeedsYouRows);
        expect(rows.map((row) => [row.key, row.title, row.sub])).toEqual([
            ["meet:uuid-adam", "Adam would like to meet you", "Also in Sunset Studio"],
        ]);
        rows[0].open();
        expect(game.openBrickChat).toHaveBeenCalledWith("mine");
    });

    it("shows the card of the person whose row was opened, not the oldest", async () => {
        const sara = { ...adam, uuid: "uuid-sara", name: "Sara", at: "2026-12-23T10:00:00.000Z" };
        friends.set(listWith([adam, sara]));
        get(meetNeedsYouRows)[1].open();
        const target = show(MeetRequests, {});
        await settle();
        expect(by("meetRequest")?.textContent).toContain("Sara would like to meet you");
        by("meetSayYes")?.click();
        await settle();
        expect(game.runFriendAction).toHaveBeenCalledWith("uuid-sara", "Sara", "accept");
        // Once theirs is answered, the oldest is next
        expect(target.textContent).toContain("Adam would like to meet you");
    });

    it("starts the new chat with the words that asked", () => {
        const target = show(FriendHello, { name: "Lina", hello: HELLO, mine: true });
        expect(target.textContent).toContain("Lina said yes. You are friends now.");
        expect(target.textContent).toContain(HELLO);
    });
});
