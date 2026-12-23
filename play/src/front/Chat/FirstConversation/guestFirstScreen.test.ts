// @vitest-environment jsdom
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../i18n/i18n-svelte";
import { loadLocale } from "../../../i18n/i18n-util.sync";
import { selectedRoomStore } from "../Stores/SelectRoomStore";
import { leaveUnsent } from "../Stores/CarriedAttachments";
import GuestFirst from "./GuestFirst.svelte";
import { GUEST_BRICK_CONTACT } from "./guestFirst";

const mock = vi.hoisted(() => ({ resolve: vi.fn(), keepChat: vi.fn(), available: vi.fn() }));
vi.mock("./open", () => ({ resolveContact: mock.resolve, continueChat: mock.keepChat }));
vi.mock("../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { guestBrickAvailable: mock.available },
}));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: { currentStartedRoom: { roomName: "Default Room", wamUrl: undefined } },
}));
vi.mock("../../Components/Modal/MainModal.svelte", async () => ({
    default: (await import("../../../../tests/front/Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../Bricks/GuestBrickSignIn.svelte", async () => ({
    default: (await import("../../../../tests/front/Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../Components/Room/RoomTimeline.svelte", async () => ({
    default: (await import("../../../../tests/front/Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../Stores/SelectRoomStore", async () => ({
    selectedRoomStore: (await import("svelte/store")).writable(undefined),
}));

const settle = async () => {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const brick = (lines: unknown[]) => ({ id: "guest-brick", current: () => ({ lines }) });

describe("a guest's first screen", () => {
    let components: { $destroy: () => void }[] = [];
    const show = async () => {
        const go = vi.fn();
        components.push(new GuestFirst({ target: document.body, props: { contact: GUEST_BRICK_CONTACT, go } }));
        await settle();
        return go;
    };

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        selectedRoomStore.set(undefined);
        mock.keepChat.mockReset();
        mock.available.mockReset().mockResolvedValue(true);
        mock.resolve.mockReset().mockResolvedValue({ room: brick([]) });
    });
    afterEach(() => {
        components.forEach((component) => component.$destroy());
        components = [];
        document.body.innerHTML = "";
    });

    it("names the room, says it is open to guests and waits for the person", async () => {
        const go = await show();
        expect(find("guestFirstPlace")?.textContent).toContain("Default Room");
        expect(find("guestFirstPlace")?.textContent).toContain("Open to guests");
        expect(find("guestFirstEnter")?.textContent).toContain("Enter as a guest");
        expect(get(selectedRoomStore)).toBeDefined();
        expect(go).not.toHaveBeenCalled();
    });

    it("goes into the room once, and opens no chat over it when nothing was said", async () => {
        const go = await show();
        find("guestFirstEnter")?.click();
        find("guestFirstEnter")?.click();
        expect(go).toHaveBeenCalledOnce();
        expect(mock.keepChat).not.toHaveBeenCalled();
        expect(get(selectedRoomStore)).toBeUndefined();
    });

    it("brings along what was said", async () => {
        const chat = brick([{ from: "guest", text: "hello" }]);
        mock.resolve.mockResolvedValue({ room: chat });
        const go = await show();
        find("guestFirstPlace")?.click();
        expect(mock.keepChat).toHaveBeenCalledWith(chat);
        expect(go).toHaveBeenCalledOnce();
    });

    it("opens the chat in the room when its box still holds words or files, though nothing was said", async () => {
        const chat = brick([]);
        mock.resolve.mockResolvedValue({ room: chat });
        await show();
        find("guestFirstEnter")?.click();
        // What the message box does as it closes with the screen
        leaveUnsent("guest-brick", [], "half a thought");
        expect(mock.keepChat).toHaveBeenCalledWith(chat);
    });

    it("counts a file or note still uploading as said", async () => {
        const chat = { ...brick([]), uploading: true };
        mock.resolve.mockResolvedValue({ room: chat });
        await show();
        find("guestFirstEnter")?.click();
        expect(mock.keepChat).toHaveBeenCalledWith(chat);
        expect(get(selectedRoomStore)).toBeDefined();
    });

    it("steps aside at once when there is no Brick for guests", async () => {
        mock.available.mockResolvedValue(false);
        expect(await show()).toHaveBeenCalledOnce();
    });

    it("steps aside when the chat can't be opened", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        mock.resolve.mockRejectedValue(new Error("offline"));
        expect(await show()).toHaveBeenCalledOnce();
    });
});
