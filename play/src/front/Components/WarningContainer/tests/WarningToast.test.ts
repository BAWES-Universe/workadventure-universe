// @vitest-environment jsdom
import { get, type Writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import WarningToast from "../WarningToast.svelte";
import { ROUTINE_WARNING_MS, warningMessageStore } from "../../../Stores/ErrorStore";

// The tests run Svelte's server build; the card needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

vi.mock("../../../../i18n/i18n-svelte", async () => (await import("../../Woka/tests/i18nStub")).i18nStub);

const layout = vi.hoisted(() => ({
    editing: undefined as unknown,
    looking: undefined as unknown,
    phone: undefined as unknown,
}));
vi.mock("../../../Stores/MapEditorStore", async () => {
    const { writable } = await import("svelte/store");
    layout.editing = writable(false);
    layout.looking = writable(false);
    return { mapEditorToolbarInUseStore: layout.editing, mapExplorationModeStore: layout.looking };
});
vi.mock("../../MapEditor/MapEditorSideBarWidthStore", async () => {
    const { writable } = await import("svelte/store");
    return { mapEditorSideBarWidthStore: writable(448) };
});
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const { writable } = await import("svelte/store");
    layout.phone = writable(false);
    return { mobileLayoutStore: layout.phone };
});

describe("the warning card", () => {
    let component: WarningToast | undefined;
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        for (const warning of get(warningMessageStore)) warningMessageStore.close(warning.id);
        (layout.editing as Writable<boolean>).set(false);
        (layout.phone as Writable<boolean>).set(false);
        (layout.looking as Writable<boolean>).set(false);
        document.body.innerHTML = "";
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    function mount() {
        const target = document.createElement("div");
        document.body.append(target);
        component = new WarningToast({ target });
    }

    const part = (name: string) => document.querySelector<HTMLElement>(`[data-testid="${name}"]`);

    it("shows one warning with how many more wait, and the X moves on to the next", async () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        mount();
        warningMessageStore.addWarningMessage("change not saved", { stays: true });
        warningMessageStore.addWarningMessage("voice note not sent", { stays: true });
        await tick();

        expect(document.querySelectorAll('[data-testid="warning-toast"]')).toHaveLength(1);
        expect(part("warning-toast-message")?.textContent).toBe("voice note not sent");
        expect(part("warning-toast-count")?.textContent).toBe("+2");

        part("warning-toast-close")?.click();
        await tick();
        expect(part("warning-toast-message")?.textContent).toBe("change not saved");
        expect(part("warning-toast-count")?.textContent).toBe("+1");

        part("warning-toast-close")?.click();
        await tick();
        expect(part("warning-toast-message")?.textContent).toBe("camera off");
        expect(part("warning-toast-count")).toBeNull();
    });

    it("moves under the room editor's top bar, over its layer, while editing on a phone", async () => {
        warningMessageStore.addWarningMessage("change not saved", { stays: true });
        mount();
        expect(part("warning-toast")?.classList).not.toContain("warning-toast-editing");

        (layout.editing as Writable<boolean>).set(true);
        (layout.phone as Writable<boolean>).set(true);
        await tick();
        expect(part("warning-toast")?.classList).toContain("warning-toast-editing");
        expect(part("warning-toast")?.classList).toContain("warning-toast-phone");
    });

    it("keeps to the left while looking around the map", async () => {
        warningMessageStore.addWarningMessage("no access", { stays: true });
        mount();
        (layout.looking as Writable<boolean>).set(true);
        await tick();
        expect(part("warning-toast")?.classList).toContain("warning-toast-looking");
    });

    it("keeps a routine warning while a ring lies over it, and clears it once it can be seen", () => {
        vi.useFakeTimers();
        const ring = document.createElement("div");
        ring.dataset.testid = "ringOverlay";
        ring.append(document.createElement("section"));
        document.body.append(ring);
        // jsdom lays nothing out: every box is in the same place, so the ring lies over the card while it is there
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            right: 100,
            bottom: 50,
        } as DOMRect);
        warningMessageStore.addWarningMessage("no access");
        mount();

        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(get(warningMessageStore)).toHaveLength(1);

        ring.remove();
        vi.advanceTimersByTime(ROUTINE_WARNING_MS + 500);
        expect(get(warningMessageStore)).toHaveLength(0);
    });

    it("waits under the Places list on a phone only: on a computer the card lies over it", () => {
        vi.useFakeTimers();
        const places = document.createElement("div");
        places.dataset.testid = "look-around-places";
        document.body.append(places);
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            right: 100,
            bottom: 50,
        } as DOMRect);
        (layout.phone as Writable<boolean>).set(true);
        warningMessageStore.addWarningMessage("no access");
        mount();

        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(get(warningMessageStore)).toHaveLength(1);

        (layout.phone as Writable<boolean>).set(false);
        vi.advanceTimersByTime(ROUTINE_WARNING_MS + 500);
        expect(get(warningMessageStore)).toHaveLength(0);
    });
});
