import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { toggleDiscover, toggleExploreList } = vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {};
    return { toggleDiscover: vi.fn(), toggleExploreList: vi.fn() };
});

// The tests run Svelte's server build, where onMount does nothing; the column needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../Administration/AnalyticsClient", () => ({
    analyticsClient: new Proxy({}, { get: () => () => {} }),
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../Phaser/Game/MapEditor/ExploreTheRoom", () => ({
    enterExploreTheRoom: vi.fn(),
    leaveExploreTheRoom: vi.fn(),
}));
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const { writable } = await import("svelte/store");
    return { mobileLayoutStore: writable(true) };
});
vi.mock("../../../Artifacts/Discover/button", async () => {
    const { writable } = await import("svelte/store");
    return { toggleDiscover, discoverInFrontStore: writable(false) };
});
vi.mock("../../Exploration/toggleExploreList", () => ({ toggleExploreList }));

import { loadAllLocales } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { discoverInFrontStore } from "../../../Artifacts/Discover/button";
import { roomListActivated } from "../../../Stores/MenuStore";
import { mobileLayoutStore } from "../../../Stores/MobileLayoutStore";
import { roomListVisibilityStore } from "../../../Stores/ModalStore";
import ExplorerMenu from "../ExplorerMenu.svelte";

const phone = mobileLayoutStore as unknown as { set(value: boolean): void };
const inFront = discoverInFrontStore as unknown as { set(value: boolean): void };

describe("the column beside Express", () => {
    let target: HTMLElement;
    let component: ExplorerMenu | undefined;
    const find = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const words = () => Array.from(target.querySelectorAll(".explorer-word"), (word) => word.textContent?.trim());

    async function show() {
        component = new ExplorerMenu({ target });
        await tick();
    }

    beforeAll(() => loadAllLocales());
    beforeEach(() => {
        setLocale("en-US");
        phone.set(true);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
        roomListActivated.set(true);
        roomListVisibilityStore.set(false);
        inFront.set(false);
        vi.clearAllMocks();
    });

    it("holds Discover, Rooms and Map on a phone, each with its word", async () => {
        await show();
        expect(words()).toEqual(["Discover", "Rooms", "Map"]);
        expect(find("discover-tile")?.getAttribute("aria-pressed")).toBe("false");
        find("discover-tile")?.click();
        expect(toggleDiscover).toHaveBeenCalledOnce();
        inFront.set(true);
        await tick();
        expect(find("discover-tile")?.getAttribute("aria-pressed")).toBe("true");
        find("explore-tile")?.click();
        expect(toggleExploreList).toHaveBeenCalledOnce();
    });

    it("has Discover where there is no room list", async () => {
        roomListActivated.set(false);
        await show();
        expect(words()).toEqual(["Discover", "Map"]);
    });

    it("goes while the room list covers a phone's side", async () => {
        await show();
        roomListVisibilityStore.set(true);
        await tick();
        expect(find("actions-explorer")).toBeNull();
        roomListVisibilityStore.set(false);
        await tick();
        expect(find("actions-explorer")).not.toBeNull();
    });

    it("says it all in Arabic", async () => {
        setLocale("ar-SA");
        await show();
        expect(words()).toEqual(["اكتشف", "الغرف", "الخريطة"]);
    });

    it("has neither words nor Discover on a computer, where the bar holds it, and stays while Rooms is open", async () => {
        phone.set(false);
        roomListVisibilityStore.set(true);
        await show();
        expect(find("discover-tile")).toBeNull();
        expect(words()).toEqual([]);
        expect(find("actions-explorer")).not.toBeNull();
    });
});
