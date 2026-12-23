import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: { tryGetCurrentGameScene: () => undefined },
}));
vi.mock("../../../../Connection/ConnectionManager", () => ({ connectionManager: {} }));
vi.mock("../../../../Administration/AnalyticsClient", () => ({ analyticsClient: {} }));
vi.mock("../../../../Stores/GameSceneStore", async () => {
    const { readable } = await import("svelte/store");
    return { extensionModuleStore: readable([]) };
});
vi.mock("../../../../Stores/MapEditorStore", async () => {
    const { writable } = await import("svelte/store");
    return { mapEditorSelectedAreaPreviewStore: writable(undefined) };
});
vi.mock("../areaProperties", () => ({
    WEB_APP_SUBTYPES: [],
    areaSettingRows: () => [],
    createAppProperty: () => undefined,
    createAreaProperty: () => undefined,
    describeAreaProperty: () => ({ title: "" }),
    flagsOf: () => ({}),
    summarizeAreaProperty: () => "",
}));
// Each setting's own page has nothing to do with the name field.
vi.mock("../../PropertyEditor/PlayAudioPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/OpenWebsitePropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/OpenFilePropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/FocusablePropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/SilentPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/SpeakerMegaphonePropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/ListenerMegaphonePropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/StartPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/ExitPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/PersonalAreaPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/RightsPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/MatrixRoomPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/TooltipPropertyButton.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/LivekitRoomPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/HighlightPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/LockableAreaPropertyEditor.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../PropertyEditor/MaxUsersInAreaPropertyEditor.svelte", async () => await import("./Nothing.svelte"));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { editAreaJustDrawnStore } from "../../../../Stores/EditModeStore";
import { mapEditorSelectedAreaPreviewStore } from "../../../../Stores/MapEditorStore";
import type { AreaPreview } from "../../../../Phaser/Components/MapEditor/AreaPreview";
import AreaSettings from "../AreaSettings.svelte";

describe("the name field of an area just drawn (#2259)", () => {
    let target: HTMLElement | undefined;
    let shown: AreaSettings | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        shown?.$destroy();
        target?.remove();
    });

    // The game stops the avatar while a field has the keyboard, and hears that it let go from the focusout that
    // reaches the page (MainLayout). Without it the avatar stays stuck after the editor closes.
    it("still tells the page it let go of the keyboard when a press elsewhere takes the focus", async () => {
        const setAreaName = vi.fn();
        editAreaJustDrawnStore.set("area");
        mapEditorSelectedAreaPreviewStore.set({
            getAreaData: () => ({ id: "area", name: "" }),
            getProperties: () => [],
            setAreaName,
        } as unknown as AreaPreview);
        target = document.createElement("div");
        document.body.appendChild(target);
        shown = new AreaSettings({ target });
        await tick();
        await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
        });
        const field = target.querySelector<HTMLInputElement>("#objectName");
        expect(document.activeElement).toBe(field);
        if (!field) return;
        field.value = "Meeting room";
        field.dispatchEvent(new Event("input", { bubbles: true }));

        const heard = vi.fn();
        document.addEventListener("focusout", heard);
        // A press on Done, in the browser's order: blur, then what that changed is drawn, then focusout.
        // By then the focus has already left the field.
        const focused = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
        field.dispatchEvent(new FocusEvent("blur"));
        await tick();
        field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        await tick();
        document.removeEventListener("focusout", heard);
        focused.mockRestore();

        expect(heard).toHaveBeenCalledTimes(1);
        expect(setAreaName).toHaveBeenCalledTimes(1);
        expect(setAreaName).toHaveBeenCalledWith("Meeting room");
        expect(target.querySelector("#objectName")).toBeNull();
    });
});
