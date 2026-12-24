import { tick } from "svelte";
import type { Writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Where the status pill shows (decision 36): anywhere, except where the job is already on screen. */
const stores = vi.hoisted(() => ({} as Record<string, unknown>));
const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    askToEnd: vi.fn<(...args: unknown[]) => Promise<string>>(() => Promise.resolve("asked")),
    openBrickChat: vi.fn<(brickId: string) => Promise<unknown>>(() => Promise.resolve(undefined)),
}));

/** A mocked module whose stores the test can set by name. */
const made = vi.hoisted(() => async (values: Record<string, unknown>) => {
    const { writable } = await import("svelte/store");
    const module: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(values)) {
        module[name] = stores[name] = writable(value);
    }
    return module;
});

// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/MenuStore", () => made({ userIsConnected: true }));
vi.mock("../../../Stores/ChatStore", () => made({ chatVisibilityStore: false }));
vi.mock("../../../Stores/CoWebsiteStore", () => made({ windowSize: { width: 390, height: 800 } }));
vi.mock("../../../Stores/MapEditorStore", () => made({ mapEditorToolbarInUseStore: false }));
vi.mock("../../../Stores/MobileLayoutStore", () => made({ mobileLayoutStore: false }));
vi.mock("../../../Stores/MegaphoneStore", () => made({ liveBroadcastStore: null }));
vi.mock("../../../Stores/ScreenSharingStore", () => made({ requestedScreenSharingState: false }));
vi.mock("../../ChatSidebarWidthStore", () => made({ chatSidebarWidthStore: 335, chatFloatInsetStore: 0 }));
vi.mock("../../ChatSheetStore", () => made({ chatSheetLayoutStore: true }));
vi.mock("../../Stores/ChatStore", () =>
    made({ navChat: { key: "chat" }, bricksPageOpenStore: false, findGroupOpenStore: false })
);
vi.mock("../../Stores/SelectRoomStore", () => made({ selectedRoomStore: undefined }));
vi.mock("../Call/CallStore", () => made({ botCallStore: undefined, callBarInChatStore: false }));
vi.mock("../BrickChat", () => ({ openBrickChat: game.openBrickChat }));
vi.mock("../MyBricksStore", async () => {
    const { readable } = await import("svelte/store");
    return {
        ...(await made({ myBricksStore: [{ id: "b1", name: "Scout", characterTextureId: null }] })),
        brickPicture: () => readable(undefined),
        loadMyBricks: () => Promise.resolve(),
    };
});
vi.mock("../../Components/TopRow/TopRowAvatar.svelte", async () => await import("./JobPillAvatarStub.svelte"));
vi.mock("../Computer/OpenComputerJobs", () => ({ askToEnd: game.askToEnd }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import JobPillHost from "../Computer/JobPillHost.svelte";
import { showingJobBar } from "../Computer/JobOnScreen";

const set = (name: string, value: unknown) => (stores[name] as Writable<unknown>).set(value);

describe("where the status pill shows", () => {
    let target: HTMLElement;
    let host: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(async () => {
        game.getBrickComputer.mockResolvedValue({
            computer: {
                available: true,
                on: true,
                machine: "working",
                job: { id: "j1", title: "Visa form", status: "running", control: "brick" },
                queued: [],
            },
        });
        set("chatVisibilityStore", false);
        set("selectedRoomStore", undefined);
        set("bricksPageOpenStore", false);
        set("mapEditorToolbarInUseStore", false);
        // Hand transitions the clock they time with, so a 180 ms fade lasts 180 ms (see ComputerStopDialog.test.ts)
        const frame = window.requestAnimationFrame.bind(window);
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
            frame(() => callback(performance.now()))
        );
        target = document.createElement("div");
        document.body.appendChild(target);
        host = new JobPillHost({ target });
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
    });
    afterEach(() => {
        host?.$destroy();
        target.remove();
        vi.restoreAllMocks();
    });

    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it("shows on the map; Stop asks, and a tap opens the chat", () => {
        expect(byId("brickJobPill")?.textContent).toContain("Scout · Visa form");
        byId("brickJobPillAction")?.click();
        expect(game.askToEnd).toHaveBeenCalledWith(expect.objectContaining({ id: "b1" }), {
            stop: true,
            askOne: true,
        });
        byId("brickJobPillOpen")?.click();
        expect(game.openBrickChat).toHaveBeenCalledWith("b1");
    });

    it("says it once: not over the list of chats, nor over that Brick's own chat", async () => {
        const gone = async () => {
            await tick();
            // The pill leaves with a short fade: it is on its way out
            await vi.waitFor(() => expect(byId("brickJobPill")).toBeNull(), { timeout: 3000 });
        };
        set("chatVisibilityStore", true);
        await gone();
        set("selectedRoomStore", { id: "another chat" });
        await tick();
        expect(byId("brickJobPill")).not.toBeNull();
        const hide = showingJobBar("b1");
        await gone();
        hide();
    });

    it("sits under the Settings window, an invite and the install card, and leaves a phone's room editing alone", async () => {
        const layer = byId("brickJobPill")?.closest(".fixed")?.className;
        expect(layer).toContain("z-[640]");
        set("mapEditorToolbarInUseStore", true);
        await tick();
        await vi.waitFor(() => expect(byId("brickJobPill")).toBeNull(), { timeout: 3000 });
    });

    it("leaves a sideways phone's room editing alone too", async () => {
        set("windowSize", { width: 844, height: 390 });
        set("mobileLayoutStore", true);
        set("mapEditorToolbarInUseStore", true);
        await tick();
        await vi.waitFor(() => expect(byId("brickJobPill")).toBeNull(), { timeout: 3000 });
        set("mobileLayoutStore", false);
        set("windowSize", { width: 390, height: 800 });
    });

    it("stays on the Bricks page, which takes the list's place", async () => {
        set("chatVisibilityStore", true);
        set("bricksPageOpenStore", true);
        await tick();
        expect(byId("brickJobPill")).not.toBeNull();
    });
});
