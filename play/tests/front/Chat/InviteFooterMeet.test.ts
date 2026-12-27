import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable } from "svelte/store";

const scene = vi.hoisted(() => ({
    CurrentPlayer: { x: 100, y: 200 },
    getStartPositionNames: () => ["start"],
    room: { roomName: "Welcome room", isChatOnlineListEnabled: false },
}));

vi.mock("../../../src/front/Phaser/Game/GameManager", () => ({
    gameManager: {
        tryGetCurrentGameScene: () => scene,
        chatConnection: { connectionStatus: readable("ONLINE"), isGuest: readable(false) },
    },
}));
vi.mock("../../../src/front/Stores/MenuStore", () => ({
    inviteUserActivated: writable(true),
    userIsConnected: writable(true),
}));
vi.mock("../../../src/front/Chat/Stores/ChatStore", () => ({
    chatInviteSheetHeightStore: writable(0),
    chatSearchBarValue: writable(""),
    chatSearchOpenStore: writable(false),
    inviteCardRequestStore: writable(false),
    navChat: writable({ key: "chat" }),
}));
vi.mock("../../../src/front/Administration/AnalyticsClient", () => ({
    analyticsClient: { openInvite: vi.fn(), inviteCopyLink: vi.fn(), inviteCopyLinkWalk: vi.fn() },
}));
vi.mock("../../../src/front/Chat/Components/Header/ChatHeaderNewMenu", () => ({
    focusChatSearchRequest: writable(false),
    getNewChatOptions: () => [],
}));
vi.mock("../../../src/front/Chat/Components/Header/ChatHeaderNewMenu.svelte", async () => ({
    default: (await import("./stubs/Empty.svelte")).default,
}));
vi.mock("../../../src/front/Chat/Components/ChatHeader.svelte", async () => ({
    default: (await import("./stubs/Empty.svelte")).default,
}));
vi.mock("../../../src/front/Chat/Bricks/GuestBrickStore", () => ({ guestBrickEntries: readable([]) }));
vi.mock("../../../src/front/Chat/Bricks/GuestBrickSignIn.svelte", async () => ({
    default: (await import("./stubs/Empty.svelte")).default,
}));
// Every text is "": the test reads the buttons by their test ids.
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (): unknown => new Proxy(() => "", { get: () => deep() });
    return { default: readable(deep()) };
});

const meetApi = vi.hoisted(() => ({
    create: vi.fn(() => Promise.resolve({ code: "abc", expiresAt: 0, created: true })),
    end: vi.fn(() => Promise.resolve({})),
}));
vi.mock("../../../src/front/Meet/hostMeetApi", () => ({ MEET_NOW_AVAILABLE: true, hostMeetApi: meetApi }));

import InviteFooter from "../../../src/front/Chat/Components/InviteFooter.svelte";
import { hostMeetStore } from "../../../src/front/Meet/hostMeetStore";

function byTestId(id: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (!element) throw new Error(`No element with data-testid ${id}`);
    return element;
}

/** Lets the answered promises and the redraws they cause finish. */
async function settle(): Promise<void> {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
}

async function pickMeetNow(): Promise<void> {
    byTestId("chatInviteButton").click();
    await tick();
    byTestId("chatInviteMeet").click();
    await settle();
}

describe("InviteFooter: Meet now", () => {
    const writeText = vi.fn<(text: string) => Promise<void>>();
    let component: InviteFooter;

    beforeEach(() => {
        meetApi.create.mockClear();
        meetApi.end.mockClear();
        hostMeetStore.set(undefined);
        writeText.mockReset().mockResolvedValue();
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
        component = new InviteFooter({ target: document.body });
    });
    afterEach(() => {
        component.$destroy();
        document.body.innerHTML = "";
    });

    it("makes no call link until the choice is picked", async () => {
        byTestId("chatInviteButton").click();
        await settle();
        expect(meetApi.create).not.toHaveBeenCalled();
    });

    it("copies the call link and opens the call", async () => {
        await pickMeetNow();
        byTestId("chatInviteMeetCopy").click();
        await settle();
        expect(writeText.mock.calls[0][0]).toContain("/meet/#abc");
        expect(get(hostMeetStore)?.code).toBe("abc");
        expect(meetApi.end).not.toHaveBeenCalled();
    });

    it("cancels a link that never left the panel", async () => {
        await pickMeetNow();
        byTestId("chatInviteButton").click();
        await settle();
        expect(meetApi.end).toHaveBeenCalledWith("abc");
        expect(get(hostMeetStore)).toBeUndefined();
    });

    it("keeps a link the browser would not copy, and opens the call when the panel closes", async () => {
        writeText.mockRejectedValue(new Error("NotAllowedError"));
        await pickMeetNow();
        byTestId("chatInviteMeetCopy").click();
        await settle();
        expect(get(hostMeetStore)).toBeUndefined();
        byTestId("chatInviteButton").click();
        await settle();
        expect(meetApi.end).not.toHaveBeenCalled();
        expect(get(hostMeetStore)?.code).toBe("abc");
    });
});
