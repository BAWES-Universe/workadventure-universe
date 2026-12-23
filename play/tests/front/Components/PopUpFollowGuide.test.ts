import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { GuideTripReason, GuideTripState } from "@workadventure/messages";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

const scene = vi.hoisted(() => ({
    connection: { emitGuideStop: vi.fn(), emitFollowAbort: vi.fn() },
    CurrentPlayer: { x: 0, y: 0 },
    MapPlayersByKey: new Map([[7, { playerName: "Nora", x: 40, y: 60 }]]),
    moveTo: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../src/front/Phaser/Game/GameManager", () => ({ gameManager: { getCurrentGameScene: () => scene } }));
vi.mock("../../../src/front/Stores/PopupStore", () => ({
    popupStore: { addPopup: vi.fn(), removePopup: vi.fn() },
}));
vi.mock("../../../src/front/Components/PopUp/FollowWoka.svelte", async () => ({
    default: (await import("../Chat/stubs/Empty.svelte")).default,
}));

import PopUpFollow from "../../../src/front/Components/PopUp/PopUpFollow.svelte";
import { clearGuide, followUsersStore, receiveGuideTrip } from "../../../src/front/Stores/FollowStore";
import { loadLocale } from "../../../src/i18n/i18n-util.sync";
import { setLocale } from "../../../src/i18n/i18n-svelte";

const trip = (state: GuideTripState, reason = GuideTripReason.GUIDE_NO_REASON) => ({
    guide: 7,
    person: 1,
    tripId: "trip",
    state,
    reason,
    place: "Meeting room",
    x: 500,
    y: 500,
});

describe("the guide's bar", () => {
    let target: HTMLElement;
    let component: PopUpFollow;

    const bar = () => target.querySelector('[data-testid="guide-bar"]');
    const button = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const text = () => bar()?.textContent?.replace(/\s+/g, " ").trim();

    async function show(state: GuideTripState, reason?: GuideTripReason) {
        receiveGuideTrip(trip(state, reason), "Nora");
        await tick();
    }

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(() => {
        vi.clearAllMocks();
        followUsersStore.stopFollowing();
        clearGuide();
        target = document.createElement("div");
        document.body.appendChild(target);
        component = new PopUpFollow({ target });
    });

    afterEach(() => {
        component.$destroy();
        target.remove();
        clearGuide();
    });

    it("takes the place of the follow pill while going, with Stop", async () => {
        followUsersStore.addFollowRequest({ userId: 7, name: "Nora" });
        followUsersStore.follow();
        await show(GuideTripState.GUIDE_GOING);

        expect(text()).toBe("To Meeting room with Nora Stop");
        expect(target.querySelector('[data-testid="follow-pill"]')).toBeNull();

        button("guide-stop")?.click();
        await tick();
        expect(scene.connection.emitGuideStop).toHaveBeenCalledWith(7, "trip");
        expect(bar()).toBeNull();
    });

    it("walks to the guide on Keep going", async () => {
        await show(GuideTripState.GUIDE_WAITING);

        expect(text()).toBe("Nora is waiting Keep going");
        expect(button("guide-stop")?.getAttribute("aria-label")).toBe("Stop");
        button("guide-keep-going")?.click();
        expect(scene.moveTo).toHaveBeenCalledWith({ x: 40, y: 60 }, true);
    });

    it("says they are there", async () => {
        await show(GuideTripState.GUIDE_ARRIVED);

        expect(text()).toBe("You're here Meeting room");
    });

    it("walks to the place on Walk me there once the guide left", async () => {
        await show(GuideTripState.GUIDE_LEFT, GuideTripReason.GUIDE_WAITED);

        expect(text()).toBe("Nora left Walk me there");
        expect(button("guide-close")?.getAttribute("aria-label")).toBe("Close");
        button("guide-walk-me")?.click();
        await tick();
        expect(scene.moveTo).toHaveBeenCalledWith({ x: 500, y: 500 }, true);
        expect(bar()).toBeNull();
    });

    it.each([
        [GuideTripReason.GUIDE_BLOCKED, "Nora can't get there"],
        [GuideTripReason.GUIDE_TARGET_GONE, "Meeting room isn't here anymore"],
    ])("offers only Close when there is nowhere to walk (%s)", async (reason, words) => {
        await show(GuideTripState.GUIDE_LEFT, reason);

        expect(text()).toBe(words);
        expect(button("guide-walk-me")).toBeNull();
        expect(button("guide-close")).not.toBeNull();
    });

    it.each([GuideTripState.GUIDE_WAITING, GuideTripState.GUIDE_LEFT])(
        "lets the words take two lines on a phone (%s)",
        async (state) => {
            await show(state);

            expect(bar()?.querySelector("span.mobile\\:line-clamp-2")).not.toBeNull();
        }
    );
});
