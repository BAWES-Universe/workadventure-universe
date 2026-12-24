// @vitest-environment jsdom
import { get, type Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    chat: undefined as unknown,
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
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    layout.chat = writable(false);
    return { chatVisibilityStore: layout.chat };
});
vi.mock("../../../Chat/ChatSheetStore", async () => {
    const { writable } = await import("svelte/store");
    return { chatSheetLayoutStore: writable(false) };
});
vi.mock("../../../Chat/ChatSidebarWidthStore", async () => {
    const { writable } = await import("svelte/store");
    return { chatSidebarWidthStore: writable(335), chatFloatInsetStore: writable(16) };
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
        (layout.chat as Writable<boolean>).set(false);
        document.body.innerHTML = "";
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    // jsdom lays nothing out and cannot say what is in front: each test that waits long enough says it
    beforeEach(() => {
        document.elementFromPoint = () => null;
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

    it("is told how far in the floating chat reaches", async () => {
        warningMessageStore.addWarningMessage("no access", { stays: true });
        mount();
        expect(part("warning-toast")?.classList).not.toContain("warning-toast-by-chat");

        (layout.chat as Writable<boolean>).set(true);
        await tick();
        expect(part("warning-toast")?.classList).toContain("warning-toast-by-chat");
        expect(part("warning-toast")?.getAttribute("style")).toContain("--chat-edge: 351px");
    });

    it("keeps a routine warning while something lies over it, and clears it once it can be seen", () => {
        vi.useFakeTimers();
        const sheet = document.createElement("div");
        let inFront: Element | null = sheet;
        document.elementFromPoint = () => inFront;
        warningMessageStore.addWarningMessage("no access");
        mount();

        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(get(warningMessageStore)).toHaveLength(1);

        inFront = part("warning-toast-message");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS + 500);
        expect(get(warningMessageStore)).toHaveLength(0);
    });
});
