import { tick } from "svelte";
import { writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import PersonButtons from "./PersonButtons.svelte";

vi.mock("../../../../i18n/i18n-svelte", () => ({ default: writable({}), locale: writable("en-US") }));
const notice = vi.hoisted(() => ({ set: (_text: string | undefined) => {} }));
vi.mock("../../../Chat/Components/UserList/FriendActions", () => {
    const store = writable<string | undefined>(undefined);
    notice.set = store.set;
    return { friendNoticeStore: store };
});
vi.mock("../../../Chat/Components/UserList/FriendMenuAction", () => ({ friendMenuAction: () => undefined }));
vi.mock("../../../Chat/Stores/FriendsStore", () => ({
    friendsEnabledStore: writable(true),
    friendsStore: writable({ status: "signedOut" }),
    relationshipsStore: writable(new Map()),
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: { tryGetCurrentGameScene: () => undefined } }));

describe("Buttons on a person's page", () => {
    it("says there why a friend request did not go through", async () => {
        const view = new PersonButtons({ target: document.body, props: { person: "sara", name: "Sara" } });
        expect(document.querySelector('[role="alert"]')).toBeNull();
        notice.set("Sara is not taking requests.");
        await tick();
        expect(document.querySelector('[role="alert"]')?.textContent).toBe("Sara is not taking requests.");
        view.$destroy();
    });
});
