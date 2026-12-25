import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import type * as SvelteRuntime from "svelte";
import { GuideTripReason, GuideTripState } from "@workadventure/messages";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

// The front reads its configuration from window.env at import time
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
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
vi.mock("../../../src/front/Components/Guide/BrickFace.svelte", async () => ({
    default: (await import("../Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../../../src/front/Stores/CameraTilesClearStore", () => ({
    cameraTilesClearStore: { subscribe: (run: (value: number) => void) => (run(200), () => undefined) },
}));
/** Whether the phone's chat sheet is up. */
const sheet = vi.hoisted(() => ({ up: false }));
vi.mock("../../../src/front/Stores/ChatStore", () => ({
    chatVisibilityStore: { subscribe: (run: (value: boolean) => void) => (run(sheet.up), () => undefined) },
}));
vi.mock("../../../src/front/Chat/ChatSidebarWidthStore", () => ({
    chatFloatInsetStore: { subscribe: (run: (value: number) => void) => (run(0), () => undefined) },
    chatSidebarWidthStore: { subscribe: (run: (value: number) => void) => (run(0), () => undefined) },
}));
vi.mock("../../../src/front/Chat/ChatSheetStore", () => ({
    chatSheetLayoutStore: { subscribe: (run: (value: boolean) => void) => (run(sheet.up), () => undefined) },
}));

import GuideCard from "../../../src/front/Components/Guide/GuideCard.svelte";
import { popupStore } from "../../../src/front/Stores/PopupStore";
import { clearGuide, followUsersStore, guideTripStore, receiveGuideTrip } from "../../../src/front/Stores/FollowStore";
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

describe("the guide's card", () => {
    let target: HTMLElement;
    let component: GuideCard;

    const card = () => target.querySelector('[data-testid="guide-bar"]');
    const button = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const text = () => card()?.textContent?.replace(/\s+/g, " ").trim();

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
        component = new GuideCard({ target });
    });

    afterEach(() => {
        component.$destroy();
        target.remove();
        clearGuide();
    });

    it.each([[GuideTripState.GUIDE_GOING, "Nora is taking you to Meeting room Nora walks ahead. Follow along."]])(
        "ends the trip on X while on the way (%s)",
        async (state, words) => {
            await show(state);

            expect(text()).toBe(words);
            expect(button("guide-stop")?.getAttribute("aria-label")).toBe("Stop");
            expect(button("guide-close")).toBeNull();
            button("guide-stop")?.click();
            await tick();
            expect(scene.connection.emitGuideStop).toHaveBeenCalledWith(7, "trip");
            expect(get(guideTripStore)).toBeUndefined();
        }
    );

    it.each([
        ["under the row of camera tiles", false, "200px"],
        ["over the camera tiles with the phone's chat sheet up", true, "0px"],
    ])("goes %s", async (_, up, clear) => {
        component.$destroy();
        sheet.up = up;
        component = new GuideCard({ target });
        sheet.up = false;
        await show(GuideTripState.GUIDE_GOING);

        const holder = target.querySelector<HTMLElement>(".guide-holder");
        expect(holder?.style.getPropertyValue("--tiles-clear")).toBe(clear);
        expect(holder?.classList.contains("over-tiles")).toBe(up);
    });

    it("says Stop in words, not an X, while it is still coming", async () => {
        await show(GuideTripState.GUIDE_COMING);

        expect(text()).toBe("Nora is coming to you Then you go to Meeting room together. Stop");
        expect(button("guide-stop")?.querySelector("svg")).toBeNull();
        button("guide-stop")?.click();
        await tick();
        expect(scene.connection.emitGuideStop).toHaveBeenCalledWith(7, "trip");
        expect(get(guideTripStore)).toBeUndefined();
    });

    it("stands in for the follow pill while it follows the guide", async () => {
        await show(GuideTripState.GUIDE_GOING);
        vi.mocked(popupStore.addPopup).mockClear();
        followUsersStore.addFollowRequest({ userId: 7, name: "Nora" });
        expect(popupStore.addPopup).toHaveBeenCalled();
        vi.mocked(popupStore.removePopup).mockClear();
        followUsersStore.follow();
        expect(popupStore.removePopup).toHaveBeenCalledWith("popupFollow");
    });

    it("walks to the guide on Keep going", async () => {
        await show(GuideTripState.GUIDE_WAITING);

        expect(text()).toBe("You stopped, so Nora is waiting On the way to Meeting room Keep going");
        button("guide-keep-going")?.click();
        expect(scene.moveTo).toHaveBeenCalledWith({ x: 40, y: 60 }, true);
    });

    it("says they are there, and only closes on X", async () => {
        await show(GuideTripState.GUIDE_ARRIVED);

        expect(text()).toBe("You're at Meeting room Nora stays here with you for now.");
        expect(button("guide-close")?.getAttribute("aria-label")).toBe("Close");
        button("guide-close")?.click();
        await tick();
        expect(card()).toBeNull();
        expect(scene.connection.emitGuideStop).not.toHaveBeenCalled();
    });

    it("walks to the place on Walk me there once the guide left", async () => {
        await show(GuideTripState.GUIDE_LEFT, GuideTripReason.GUIDE_WAITED);

        expect(text()).toBe("Nora went back You can still get to Meeting room Walk me there");
        button("guide-walk-me")?.click();
        await tick();
        expect(scene.moveTo).toHaveBeenCalledWith({ x: 500, y: 500 }, true);
        expect(card()).toBeNull();
    });

    it.each([
        [GuideTripReason.GUIDE_BLOCKED, "Nora can't find a way to Meeting room"],
        [GuideTripReason.GUIDE_TARGET_GONE, "Meeting room isn't here anymore"],
    ])("offers only Close when there is nowhere to walk (%s)", async (reason, words) => {
        await show(GuideTripState.GUIDE_LEFT, reason);

        expect(text()).toBe(words);
        expect(button("guide-walk-me")).toBeNull();
        expect(button("guide-close")).not.toBeNull();
    });
});
