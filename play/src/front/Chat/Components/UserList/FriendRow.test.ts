import { AvailabilityStatus } from "@workadventure/messages";
import { get } from "svelte/store";
import { expect, it, vi } from "vitest";
import { LL, setLocale } from "../../../../i18n/i18n-svelte";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import type { PlacedFriend } from "./Friends";

vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: {} }));
vi.mock("../../Utils", () => ({ openDirectChatRoom: vi.fn() }));
vi.mock("../../../external-modules/admin-api/index", () => ({ canOpenOrbit: () => false }));
vi.mock("../../../Stores/MenuStore", async () => ({
    adminDashboardActivatedStore: (await import("svelte/store")).readable(false),
}));
vi.mock("../../Stores/RingStore", async () => {
    const { readable } = await import("svelte/store");
    return {
        invitesEnabledStore: readable(false),
        outgoingRingsStore: readable(new Map()),
        ringClockStore: readable(0),
        RING_MS: 0,
    };
});
vi.mock("./FriendAvatar.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./FriendMenuButton.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./PersonActionButton.svelte", async () => await import("./tests/Nothing.svelte"));
vi.mock("./FriendActions", () => ({ runFriendAction: vi.fn() }));
vi.mock("./PersonNavigation", () => ({ goToPersonRoom: vi.fn(), walkToPerson: vi.fn() }));

it.each(["en-US", "ar-SA"] as const)("keeps the locate action and its visible description in %s", async (locale) => {
    loadLocale(locale);
    setLocale(locale);
    const { default: FriendRow } = await import("./FriendRow.svelte");
    const status = AvailabilityStatus.ONLINE;
    const entry: PlacedFriend = {
        friend: { uuid: "friend", name: "Sara", chatId: "", lastSeenAt: "", characterTextures: [], presence: undefined },
        group: "here",
        session: { playUri: "https://play.test/here", roomName: "Lobby", universeName: "", worldName: "", availabilityStatus: status },
        status,
        locationUnknown: false,
    };
    const target = document.createElement("div");
    document.body.append(target);
    const row = new FriendRow({ target, props: { entry } });
    try {
        const button = target.querySelector('[data-testid="friend-name-Sara"]')!;
        expect(button.getAttribute("aria-label")).toBe(get(LL).chat.userList.locateUser({ userName: "Sara" }));
        const description = document.getElementById(button.getAttribute("aria-describedby") ?? "");
        expect(description?.textContent).toBe(get(LL).chat.friends.placeHere({ room: "Lobby" }));
    } finally {
        row.$destroy();
        target.remove();
    }
});
