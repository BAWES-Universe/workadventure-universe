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
    openChatWithFriend: vi.fn<(uuid: string) => Promise<void>>(),
    getProfileCard: vi.fn<(uuid: string) => Promise<unknown>>(),
    openBrickChat: vi.fn<(brickId: string) => Promise<unknown>>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../Components/UserList/FriendActions", () => ({ runFriendAction: game.runFriendAction }));
vi.mock("../MeetActions", () => ({ openChatWithFriend: game.openChatWithFriend }));
vi.mock("../../Stores/FriendsStore", async () => {
    const store = await import("svelte/store");
    const friendsStore = store.writable({ status: "signedOut" });
    return {
        friendsStore,
        relationshipsStore: store.derived(friendsStore, () => new Map<string, string>()),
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

import { get } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { friendsStore } from "../../Stores/FriendsStore";
import BotAskCard from "../../Components/Bots/BotAskCard.svelte";
import type { BotAsk } from "../../Bots/BotAsk";
import BrickPeople from "../BrickPeople.svelte";
import FriendHello from "../FriendHello.svelte";
import MeetRequests from "../MeetRequests.svelte";
import { meetNeedsYouRows } from "../MeetNeedsYou";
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
    game.openChatWithFriend.mockResolvedValue(undefined);
    game.getProfileCard.mockResolvedValue({ bio: "I build café rooms.", links: [], stamps: [] });
    game.openBrickChat.mockResolvedValue(undefined);
    friends.set({ status: "signedOut" });
});
afterEach(() => {
    pieces.splice(0).forEach((piece) => piece.$destroy());
    document.body.innerHTML = "";
});

describe("the profile under the answer", () => {
    it("shows what they share and asks to meet with one tap", async () => {
        const onAsk = vi.fn(() => Promise.resolve());
        const target = show(BrickPeople, { people: [lina()], onAsk, onMessage: vi.fn() });
        expect(target.textContent).toContain("Also in Sunset Studio");
        expect(target.textContent).toContain("Lighting designer.");
        expect(target.textContent).toContain("Harbour Hall");
        by("brickPersonAsk")?.click();
        await settle();
        expect(onAsk).toHaveBeenCalledWith(lina());
        expect((by("brickPersonAsk") as HTMLButtonElement).disabled).toBe(true);
    });

    it("never offers to ask someone who takes no requests, or a friend", () => {
        const closed = show(BrickPeople, { people: [lina({ canAsk: false })], onAsk: vi.fn(), onMessage: vi.fn() });
        expect(closed.textContent).toContain("Lina isn't taking friend requests.");
        expect(by("brickPersonAsk")).toBeNull();
        pieces.splice(0).forEach((piece) => piece.$destroy());
        document.body.innerHTML = "";
        show(BrickPeople, { people: [lina({ relationship: "friends" })], onAsk: vi.fn(), onMessage: vi.fn() });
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

describe("the send card", () => {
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

    it("starts the new chat with the words that asked", () => {
        const target = show(FriendHello, { name: "Lina", hello: HELLO, mine: true });
        expect(target.textContent).toContain("Lina said yes. You are friends now.");
        expect(target.textContent).toContain(HELLO);
    });
});
