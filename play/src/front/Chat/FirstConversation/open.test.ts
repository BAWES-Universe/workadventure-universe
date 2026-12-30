import { beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { userIsConnected } from "../../Stores/MenuStore";
import { continueChat, resolveContact } from "./open";
import { keepFirstWords, keptFirstWords } from "./link";
const mock = vi.hoisted(() => ({
    init: vi.fn(),
    connect: vi.fn(),
    lookup: vi.fn(),
    create: vi.fn(),
    direct: vi.fn(),
    show: vi.fn(),
    refresh: vi.fn(),
    report: vi.fn(),
    loadDraft: vi.fn(),
    saveDraft: vi.fn(),
    world: { key: "https://game.test", isChatEnabled: true, isMatrixChatEnabled: true },
}));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: { currentStartedRoom: mock.world, getChatConnection: mock.connect },
}));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { getChatId: () => "@me:chat", getAuthToken: () => "account" },
}));
vi.mock("../../external-modules/bots/services/BotApiService", () => ({ botApiService: { initialize: mock.init } }));
vi.mock("../../external-modules/bots/services/BotServerUrl", () => ({ getBotServerUrl: () => undefined }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.test" }));
vi.mock("../../Stores/MenuStore", async () => ({ userIsConnected: (await import("svelte/store")).writable(true) }));
vi.mock("../../Stores/GameSceneStore", async () => ({
    gameSceneIsLoadedStore: (await import("svelte/store")).writable(true),
}));
vi.mock("../../Stores/Utils/waitForStoreValue", () => ({ waitForStoreValue: vi.fn() }));
vi.mock("../../Notification/findChatRoom", () => ({ findChatRoom: mock.lookup }));
vi.mock("../Bricks/GuestBrick", () => ({ GUEST_BRICK_ID: "guest-brick" }));
vi.mock("../Bricks/Brick", () => ({ brickChatId: () => "@bot_a:chat" }));
vi.mock("../Bricks/MyBricksStore", () => ({ loadMyBricks: vi.fn() }));
vi.mock("../Bricks/GuestBrickStore", () => ({ guestBrickRoom: () => ({ id: "guest-brick", refresh: mock.refresh }) }));
vi.mock("../Utils", () => ({ showRoom: mock.show }));
vi.mock("../Bricks/Apps/OpenApps", () => ({ openAppsPage: vi.fn() }));
vi.mock("../../Stores/ChatStore", () => ({ chatVisibilityStore: { set: vi.fn() } }));
vi.mock("../../Notification/Push/PushActivity", () => ({ startPushActivity: mock.report }));
vi.mock("../Services/DraftMessageService", () => ({
    draftMessageService: {
        updateDraft: async (id: string, next: (draft: unknown) => unknown) => {
            const value = next(await mock.loadDraft(id));
            if (!value) return false;
            await mock.saveDraft(value);
            return true;
        },
    },
}));
const room = { id: "!a:chat", type: "direct", myMembership: writable("join"), sendMessage: vi.fn() };
beforeEach(() => {
    vi.clearAllMocks();
    userIsConnected.set(true);
    mock.world.isChatEnabled = true;
    mock.world.isMatrixChatEnabled = true;
    mock.connect.mockResolvedValue({
        connectionStatus: writable("ONLINE"),
        getDirectRoomFor: mock.direct,
        createDirectRoom: mock.create,
    });
    room.myMembership.set("join");
    mock.lookup.mockResolvedValue(room);
    mock.direct.mockReturnValue(undefined);
    mock.create.mockResolvedValue(room);
    mock.loadDraft.mockResolvedValue(null);
    localStorage.clear();
});
describe("contact access and handoff", () => {
    it("respects the room's chat rules before connecting", async () => {
        mock.world.isChatEnabled = false;
        expect(await resolveContact({ kind: "room", id: room.id })).toBe("unavailable");
        expect(mock.connect).not.toHaveBeenCalled();
    });
    it("never substitutes the guest Brick for another contact", async () => {
        userIsConnected.set(false);
        expect(await resolveContact({ kind: "brick", id: "a" })).toBe("signin");
        expect(mock.connect).not.toHaveBeenCalled();
        await resolveContact({ kind: "brick", id: "guest-brick" });
        expect(mock.refresh).toHaveBeenCalledOnce();
    });
    it("requires current membership for notification links", async () => {
        room.myMembership.set("invite");
        expect(await resolveContact({ kind: "room", id: room.id })).toBe("unavailable");
    });
    it("opens an existing Brick conversation and hands it over without sending again", async () => {
        mock.direct.mockReturnValue(room);
        const result = await resolveContact({ kind: "brick", id: "a" });
        expect(mock.direct).toHaveBeenCalledWith("@bot_a:chat");
        expect(mock.connect).toHaveBeenCalledWith(true);
        if (typeof result === "string" || !("room" in result)) throw Error();
        await continueChat(result.room);
        expect(mock.show).toHaveBeenCalledWith(room);
        expect(room.sendMessage).not.toHaveBeenCalled();
    });
    it("does not create a new direct chat until the person sends", async () => {
        const result = await resolveContact({ kind: "person", id: "@a:chat" });
        expect(mock.create).not.toHaveBeenCalled();
        if (typeof result === "string" || !("start" in result)) throw Error();
        await result.start();
        expect(mock.create).toHaveBeenCalledWith("@a:chat");
        expect(get(userIsConnected)).toBe(true);
    });
    it("tells Orbit this tab is in front, as the map does, and never for a guest", async () => {
        userIsConnected.set(false);
        await resolveContact({ kind: "brick", id: "guest-brick" });
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(mock.report).not.toHaveBeenCalled();
        userIsConnected.set(true);
        mock.direct.mockReturnValue(room);
        await resolveContact({ kind: "person", id: "@a:chat" });
        await vi.waitFor(() => expect(mock.report).toHaveBeenCalled());
    });
    it("puts words typed before the chat existed into its message box", async () => {
        mock.direct.mockReturnValue(room);
        keepFirstWords("@me:chat", "@a:chat", "see <you>");
        await resolveContact({ kind: "person", id: "@a:chat" });
        expect(mock.saveDraft).toHaveBeenCalledWith({
            id: "!a:chat-@me:chat",
            roomId: "!a:chat",
            userId: "@me:chat",
            message: "see &lt;you&gt;",
        });
        expect(keptFirstWords("@me:chat", "@a:chat")).toBe("");
    });
    it("keeps the typed words when the draft could not be saved", async () => {
        mock.direct.mockReturnValue(room);
        mock.saveDraft.mockRejectedValueOnce(new Error("no storage"));
        keepFirstWords("@me:chat", "@a:chat", "see you");
        const result = await resolveContact({ kind: "person", id: "@a:chat" });
        expect(result).toEqual({ room });
        expect(keptFirstWords("@me:chat", "@a:chat")).toBe("see you");
    });
    it("never puts them over words already in that box", async () => {
        mock.direct.mockReturnValue(room);
        mock.loadDraft.mockResolvedValue({ message: "newer" });
        keepFirstWords("@me:chat", "@a:chat", "older");
        await resolveContact({ kind: "person", id: "@a:chat" });
        expect(mock.saveDraft).not.toHaveBeenCalled();
        expect(keptFirstWords("@me:chat", "@a:chat")).toBe("older");
    });
    it("keeps a newer contact revision even when its words match what was transferred", async () => {
        mock.direct.mockReturnValue(room);
        keepFirstWords("@me:chat", "@a:chat", "see you");
        mock.saveDraft.mockImplementationOnce(() => {
            keepFirstWords("@me:chat", "@a:chat", "see you");
            return Promise.resolve();
        });
        await resolveContact({ kind: "person", id: "@a:chat" });
        expect(mock.saveDraft).toHaveBeenCalledOnce();
        expect(keptFirstWords("@me:chat", "@a:chat")).toBe("see you");
    });
});
