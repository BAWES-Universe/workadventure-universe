import { get, writable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gameSceneIsLoadedStore = writable(false);
const selectedRoomStore = writable<{ id: string } | undefined>(undefined);
const openChat = vi.fn();

vi.mock("../../Components/ActionBar/AvailabilityStatus/statusChanger", () => ({ statusChanger: {} }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: {} }));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: { getChatConnection: () => Promise.resolve({}), tryGetCurrentGameScene: () => undefined },
}));
vi.mock("../../Chat/Stores/SelectRoomStore", () => ({ selectedRoomStore }));
vi.mock("../../Stores/MyMediaStore", () => ({ proximityMeetingStore: writable(false) }));
vi.mock("../../Chat/openChat", () => ({ openChat }));
vi.mock("../../Stores/GameSceneStore", () => ({ gameSceneIsLoadedStore }));
vi.mock("../findChatRoom", () => ({ findChatRoom: () => Promise.resolve(undefined) }));

let workerListener: ((event: MessageEvent) => void) | undefined;

const tap = (chatRoomId: string) =>
    workerListener?.(new MessageEvent("message", { data: { type: "openChat", data: { chatRoomId } } }));

const settle = () =>
    new Promise((resolve) => {
        setTimeout(resolve, 0);
    });

/** A new page: its manager, and the conversation screen's own store. */
async function loadPage() {
    vi.resetModules();
    const link = await import("../../Chat/FirstConversation/link");
    await import("../NotificationManager");
    return link;
}

describe("a second notification tap while the conversation screen is open", () => {
    beforeEach(() => {
        sessionStorage.clear();
        gameSceneIsLoadedStore.set(false);
        selectedRoomStore.set(undefined);
        vi.clearAllMocks();
        Object.defineProperty(navigator, "serviceWorker", {
            configurable: true,
            value: {
                addEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
                    (workerListener = listener),
                startMessages: vi.fn(),
            },
        });
    });

    it("does not replay the older page's raw ID after consuming the encoded cold tap", async () => {
        const link = await loadPage();
        void link.waitForMapTap({ kind: "room", id: "!sara:chat" });
        const screen = get(link.beforeMap);
        workerListener?.(
            new MessageEvent("message", {
                data: { type: "openChat", data: { chatRoomId: "!sara:chat" }, legacyChatHash: true },
            })
        );
        await settle();
        expect(get(link.beforeMap)).toBe(screen);
        expect(sessionStorage.getItem("notificationPendingChat")).toBeNull();
        expect(openChat).not.toHaveBeenCalled();
    });

    it("shows the tapped chat on that screen, without waiting for the map", async () => {
        const link = await loadPage();
        void link.waitForMapTap({ kind: "room", id: "!sara:chat" });
        tap("!omar:chat");
        await settle();
        expect(get(link.beforeMap)?.contact).toEqual({ kind: "room", id: "!omar:chat" });
        expect(sessionStorage.getItem("notificationPendingChat")).toBeNull();
        expect(openChat).not.toHaveBeenCalled();
    });

    it("does so for a tap that arrives just before the screen is up", async () => {
        const link = await loadPage();
        tap("!omar:chat");
        await settle();
        void link.waitForMapTap({ kind: "room", id: "!sara:chat" });
        await settle();
        expect(get(link.beforeMap)?.contact).toEqual({ kind: "room", id: "!omar:chat" });
    });

    it("leaves the chat already shown as it is", async () => {
        const link = await loadPage();
        void link.waitForMapTap({ kind: "brick", id: "scout" });
        const screen = get(link.beforeMap);
        selectedRoomStore.set({ id: "!scout:chat" });
        tap("!scout:chat");
        await settle();
        expect(get(link.beforeMap)).toBe(screen);
    });

    it("keeps a nearby chat for the map", async () => {
        const link = await loadPage();
        void link.waitForMapTap({ kind: "room", id: "!sara:chat" });
        tap("proximity");
        await settle();
        expect(get(link.beforeMap)?.contact).toEqual({ kind: "room", id: "!sara:chat" });
        expect(openChat).not.toHaveBeenCalled();
        get(link.beforeMap)?.go();
        gameSceneIsLoadedStore.set(true);
        await settle();
        expect(openChat).toHaveBeenCalledWith("notification");
    });
});
