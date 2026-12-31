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

    const lines = () =>
        [...document.querySelectorAll('[data-testid="warning-toast-message"]')].map((line) => line.textContent?.trim());

    it("shows the newest with the others stacked under it, and the X moves on to the next", async () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        mount();
        warningMessageStore.addWarningMessage("change not saved", { title: "Not saved", stays: true });
        await tick();

        expect(document.querySelectorAll('[data-testid="warning-toast"]')).toHaveLength(1);
        expect(lines()).toEqual(["change not saved"]);
        expect(part("warning-toast-title")?.textContent).toBe("Not saved");
        expect(part("warning-toast-more")).not.toBeNull();

        part("warning-toast-close")?.click();
        await tick();
        expect(lines()).toEqual(["camera off"]);
        expect(part("warning-toast-title")).toBeNull();
        expect(part("warning-toast-more")).toBeNull();
    });

    it("shows them all on a tap, newest first, and clears them all", async () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        warningMessageStore.addWarningMessage("change not saved", { stays: true });
        mount();

        part("warning-toast-more")?.click();
        await tick();
        expect(lines()).toEqual(["change not saved", "camera off"]);

        part("warning-toast-clear")?.click();
        await tick();
        expect(get(warningMessageStore)).toHaveLength(0);
    });

    it("puts the list away on a tap outside it, and on going into the room editor", async () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        warningMessageStore.addWarningMessage("change not saved", { stays: true });
        mount();

        part("warning-toast-more")?.click();
        await tick();
        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        await tick();
        expect(lines()).toEqual(["change not saved"]);

        part("warning-toast-more")?.click();
        await tick();
        (layout.editing as Writable<boolean>).set(true);
        await tick();
        expect(lines()).toEqual(["change not saved"]);
    });

    it("does what the card's button says and takes the warning away, without opening the others", async () => {
        const run = vi.fn();
        warningMessageStore.addWarningMessage("older", { stays: true });
        warningMessageStore.addWarningMessage("no pictures", { action: { label: "Turn on", run }, stays: true });
        mount();

        part("warning-toast-action")?.click();
        await tick();
        expect(run).toHaveBeenCalledOnce();
        expect(lines()).toEqual(["older"]);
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

    it("keeps a routine warning while the tab is hidden, and gives it its whole while once the tab is back", () => {
        vi.useFakeTimers();
        let visibility: DocumentVisibilityState = "visible";
        vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
        const turn = (to: DocumentVisibilityState) => {
            visibility = to;
            document.dispatchEvent(new Event("visibilitychange"));
        };
        warningMessageStore.addWarningMessage("no access");
        mount();
        document.elementFromPoint = () => part("warning-toast-message");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 500);

        turn("hidden");
        // No look at the card has to come round first: a hidden tab's timers run late
        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(get(warningMessageStore)).toHaveLength(1);
        // One that arrives while nobody is there waits too
        warningMessageStore.addWarningMessage("chats still loading");
        vi.advanceTimersByTime(ROUTINE_WARNING_MS * 3);
        expect(get(warningMessageStore)).toHaveLength(2);

        turn("visible");
        // The newest is on the card for its whole while, then the one under it for its own
        vi.advanceTimersByTime(ROUTINE_WARNING_MS - 1);
        expect(get(warningMessageStore)).toHaveLength(2);
        vi.advanceTimersByTime(1);
        expect(get(warningMessageStore)).toHaveLength(1);
        vi.advanceTimersByTime(ROUTINE_WARNING_MS);
        expect(get(warningMessageStore)).toHaveLength(0);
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
