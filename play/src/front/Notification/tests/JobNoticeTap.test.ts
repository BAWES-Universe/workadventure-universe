import { writable } from "svelte/store";
import { expect, it, vi } from "vitest";

const loaded = writable(false);
const openBrickChatLink = vi.fn();
vi.mock("../../Components/ActionBar/AvailabilityStatus/statusChanger", () => ({ statusChanger: {} }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: {} }));
vi.mock("../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../Chat/Stores/SelectRoomStore", () => ({ selectedRoomStore: writable(undefined) }));
vi.mock("../../Stores/MyMediaStore", () => ({ proximityMeetingStore: writable(false) }));
vi.mock("../../Chat/openChat", () => ({ openChat: vi.fn() }));
vi.mock("../../Stores/GameSceneStore", () => ({ gameSceneIsLoadedStore: loaded }));
vi.mock("../../Chat/Bricks/BrickChatLink", () => ({
    brickChatLinkId: (id: string) => (id === "#brick-chat=example-brick" ? "example-brick" : undefined),
    openBrickChatLink,
}));

it("waits for the game, then uses the existing ownership-checked Brick chat link when a goal had no room", async () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: Object.assign(worker, { startMessages: vi.fn() }),
    });
    try {
        await import("../NotificationManager");
        worker.dispatchEvent(
            new MessageEvent("message", {
                data: { type: "openChat", data: { chatRoomId: "#brick-chat=example-brick" } },
            })
        );
        expect(openBrickChatLink).not.toHaveBeenCalled();
        loaded.set(true);
        await vi.waitFor(() => expect(openBrickChatLink).toHaveBeenCalledWith("example-brick"));
    } finally {
        Reflect.deleteProperty(navigator, "serviceWorker");
        sessionStorage.clear();
    }
});
