import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: { currentStartedRoom: undefined, tryGetCurrentGameScene: () => undefined },
}));
vi.mock("../../../Connection/ConnectionManager", () => ({ connectionManager: { logout: vi.fn() } }));
vi.mock("../../../Connection/LocalUserStore", () => ({ localUserStore: { setLastRoomUrl: vi.fn() } }));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const text = { warning: { reload: () => "Reload" } };
    return { default: readable(text), LL: readable(text) };
});

import { errorScreenStore } from "../../../Stores/ErrorScreenStore";
import ErrorScreen from "../ErrorScreen.svelte";

function show(code: string) {
    errorScreenStore.setErrorFromApi({
        status: "error",
        type: "error",
        title: "Room changed",
        subtitle: "This room’s address just changed.",
        code,
        details: "Still not opening? Ask for the new link.",
    });
}

describe("ErrorScreen on a room that changed or is not ready", () => {
    let component: ErrorScreen | undefined;
    let target: HTMLElement;
    const reload = vi.fn();
    const originalLocation = window.location;

    beforeEach(() => {
        reload.mockReset();
        Object.defineProperty(window, "location", { value: { ...originalLocation, reload }, configurable: true });
        target = document.createElement("div");
        document.body.append(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        errorScreenStore.delete();
        Object.defineProperty(window, "location", { value: originalLocation, configurable: true });
        document.body.innerHTML = "";
    });

    const button = () => target.querySelector<HTMLButtonElement>('[data-testid="roomReloadButton"]');

    it.each(["ROOM_CHANGED", "WAM_NOT_READY"])("offers a reload and shows no code (%s)", async (code) => {
        show(code);
        component = new ErrorScreen({ target });
        await tick();

        expect(target.textContent).not.toContain(code);
        expect(target.textContent).toContain("Still not opening? Ask for the new link.");
        button()?.click();
        expect(reload).toHaveBeenCalledOnce();
    });

    it("leaves other errors as they were", async () => {
        show("ROOM_NOT_FOUND");
        component = new ErrorScreen({ target });
        await tick();

        expect(target.textContent).toContain("Code : ROOM_NOT_FOUND");
        expect(button()).toBeNull();
    });
});
