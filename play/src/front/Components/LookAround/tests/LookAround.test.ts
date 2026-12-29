import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable, type Writable } from "svelte/store";

// Exercise both real panels. Only the game scene, its markers and the separate place card are stand-ins.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../LookAroundMap.svelte", async () => await import("../../ActionsMenu/tests/Empty.svelte"));
vi.mock("../PlaceCard.svelte", async () => await import("../../ActionsMenu/tests/Empty.svelte"));
vi.mock("../../../../i18n/i18n-svelte", async () => (await import("../../Woka/tests/i18nStub")).i18nStub);
const { leave, saveHint } = vi.hoisted(() => ({ leave: vi.fn(), saveHint: vi.fn() }));
vi.mock("../../../Phaser/Game/MapEditor/ExploreTheRoom", () => ({ leaveExploreTheRoom: leave }));
vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: { currentMapRoom: {} } }));
vi.mock("../../../Phaser/Game/MapEditor/MapEditorModeManager", () => ({ EditorToolName: {} }));
vi.mock("../../../Phaser/Components/MapEditor/AreaPreview", () => ({ AreaPreview: class {} }));
vi.mock("../../../Phaser/ECS/Entity", () => ({ Entity: class {} }));
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: { filterInMapExplorer: vi.fn() } }));
vi.mock("../../../Connection/ConnectionManager", () => ({ connectionManager: { applications: [] } }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getLookAroundHintSeen: () => false, setLookAroundHintSeen: saveHint },
}));
vi.mock("../../../Stores/MobileLayoutStore", () => ({ mobileLayoutStore: writable(false) }));
vi.mock("../../../Stores/PlayersStore", () => ({ playersStore: readable(new Map()), peopleAmongPlayers: () => 0 }));
vi.mock("../../../Stores/CameraTilesClearStore", () => ({ cameraTilesClearStore: readable(0) }));
vi.mock("../../../Stores/StreamableCollectionStore", () => ({ isBroadcastingMediaStore: readable(true) }));
vi.mock("../../../Stores/MenuStore", () => ({ mapEditorMenuVisibleStore: readable(false) }));
vi.mock("../../../Stores/UserInputStore", () => ({ mapExplorerSearchinputFocusStore: writable(false) }));
vi.mock("../../../Stores/MapEditorStore", () => ({
    mapEditorModeStore: readable(false),
    mapEditorVisibilityStore: writable(false),
    mapExplorationAreasStore: readable(new Map([["a", {}]])),
    mapExplorationEntitiesStore: readable(new Map()),
    mapExplorationObjectSelectedStore: writable(undefined),
}));
vi.mock("../placeInfo", () => ({
    getPlaceIcon: () => undefined,
    getPlaceName: () => "Fern",
    getPlacePropertyLabel: () => "Exit",
    getSettingTitle: () => "Exit",
    getPlaceSearchText: () => "fern",
    placeHasProperty: (_place: unknown, filter: string) => filter === "exit",
}));

import { mobileLayoutStore } from "../../../Stores/MobileLayoutStore";
import { mapExplorationObjectSelectedStore as selected } from "../../../Stores/MapEditorStore";
import type { Entity } from "../../../Phaser/ECS/Entity";
import { mapExplorerSearchinputFocusStore } from "../../../Stores/UserInputStore";
import LookAround from "../LookAround.svelte";

describe("Look around", () => {
    let target: HTMLElement;
    let view: LookAround;
    const find = (id: string) => target.querySelector<HTMLElement>(`[data-testid="look-around-${id}"]`);
    const click = async (element: HTMLElement | null) => {
        expect(element).not.toBeNull();
        element?.click();
        await tick();
    };

    beforeEach(() => {
        vi.useFakeTimers();
        target = document.createElement("div");
        document.body.appendChild(target);
        view = new LookAround({ target });
    });

    afterEach(() => {
        view.$destroy();
        target.remove();
        leave.mockClear();
        vi.useRealTimers();
    });

    it("shows the hint on first entry only, even after leaving without dragging", async () => {
        expect(find("hint")).not.toBeNull();
        expect(saveHint).toHaveBeenCalledWith(true);
        await vi.advanceTimersByTimeAsync(2000);
        expect(find("hint")).toBeNull();
        view.$destroy();
        view = new LookAround({ target });
        expect(find("hint")).toBeNull();
    });

    it.each([false, true])("keeps the camera and list state until Back to me, phone %s", async (phone) => {
        (mobileLayoutStore as Writable<boolean>).set(phone);
        await tick();
        await click(find("filter"));
        const chip = target.querySelector<HTMLElement>(".chip-sm");
        await click(chip);
        const input = find("search") as HTMLInputElement;
        input.focus();
        expect(get(mapExplorerSearchinputFocusStore)).toBe(true);
        input.value = "fern";
        input.dispatchEvent(new Event("input"));
        const list = target.querySelector<HTMLElement>(".places-list") as HTMLElement;
        list.scrollTop = 72;
        await click(find("toggle"));
        expect(find("toggle")?.getAttribute("aria-expanded")).toBe("false");
        expect(get(mapExplorerSearchinputFocusStore)).toBe(false);
        expect(input.closest("[hidden]")).not.toBeNull();
        expect(find("back")?.closest("[hidden]")).toBeNull();
        if (phone) {
            selected.set({} as Entity);
            await tick();
            expect(find("places")?.classList.contains("gone")).toBe(true);
            selected.set(undefined);
            await tick();
            expect(find("toggle")?.getAttribute("aria-expanded")).toBe("false");
        }
        await click(find("toggle"));
        expect(find("toggle")?.getAttribute("aria-expanded")).toBe("true");
        expect(find("search")).toBe(input);
        expect(input.closest("[hidden]")).toBeNull();
        expect(input.value).toBe("fern");
        expect(target.querySelector(".chip-sm.on")).toBe(chip);
        expect(target.querySelector(".places-list")?.scrollTop).toBe(72);
        expect(leave).not.toHaveBeenCalled();
        await click(find("toggle"));
        await click(find("back"));
        expect(leave).toHaveBeenCalledOnce();
    });
});
