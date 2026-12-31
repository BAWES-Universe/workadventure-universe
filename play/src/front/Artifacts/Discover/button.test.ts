import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {};
    window.innerWidth = 1440;
    window.innerHeight = 900;
    return { openedDiscover: vi.fn() };
});
vi.mock("../../Administration/AnalyticsClient", () => ({
    analyticsClient: new Proxy({ openedDiscover: mocks.openedDiscover } as Record<string, unknown>, {
        get: (target, key: string) => target[key] ?? (() => {}),
    }),
}));
vi.mock("../chatArtifactsList", () => ({ yourArtifactsList: () => ({ refresh: () => Promise.resolve() }) }));

import { broadcastPanelOpenStore } from "../../Stores/BroadcastStore";
import { chatVisibilityStore } from "../../Stores/ChatStore";
import { activeCoWebsiteStore, coWebsites, fullScreenCowebsite } from "../../Stores/CoWebsiteStore";
import { menuVisiblilityStore } from "../../Stores/MenuStore";
import { modalVisibilityStore, roomListVisibilityStore } from "../../Stores/ModalStore";
import { openHereTuckedStore, sideWindowInFrontStore } from "../../Stores/SideWindowInFrontStore";
import { windowInFrontStore } from "../../Stores/WindowInFrontStore";
import { YourArtifactsCoWebsite } from "../../WebRtc/CoWebsite/YourArtifactsCoWebsite";
import { openYourArtifacts } from "../openYourArtifacts";
import { discoverInFrontStore, toggleDiscover } from "./button";
import { destination, inDiscover, yoursAsked } from "./open";

const windows = () => get(coWebsites).filter((one) => one instanceof YourArtifactsCoWebsite);
/** What the window itself does once it is drawn: picks its item, and says which tab it is on. */
function drawn(tab: "discover" | "yours" = "discover") {
    activeCoWebsiteStore.set(windows()[0]);
    inDiscover.set(tab === "discover");
}
async function opened() {
    toggleDiscover();
    await vi.waitFor(() => expect(windows()).toHaveLength(1));
    await vi.waitFor(() => expect(get(destination)).toBeDefined());
    drawn();
    destination.set(undefined);
}

describe("the Discover button", () => {
    let seen = false;
    let stop: () => void;
    beforeEach(() => {
        stop = discoverInFrontStore.subscribe((value) => (seen = value));
    });
    afterEach(() => {
        stop();
        coWebsites.empty();
        inDiscover.set(false);
        destination.set(undefined);
        yoursAsked.set(false);
        roomListVisibilityStore.set(false);
        menuVisiblilityStore.set(false);
        broadcastPanelOpenStore.set(false);
        chatVisibilityStore.set(false);
        modalVisibilityStore.set(false);
        fullScreenCowebsite.set(false);
        openHereTuckedStore.set(false);
        vi.clearAllMocks();
    });

    it("opens the window on Discover, and pressed again closes it", async () => {
        expect(seen).toBe(false);
        await opened();
        expect(seen).toBe(true);
        expect(mocks.openedDiscover).toHaveBeenCalledOnce();

        toggleDiscover();
        expect(windows()).toHaveLength(0);
        expect(seen).toBe(false);
        // Closing is not another open.
        expect(mocks.openedDiscover).toHaveBeenCalledOnce();
    });

    it.each([
        ["the room list", () => roomListVisibilityStore.set(true)],
        ["Settings", () => menuVisiblilityStore.set(true)],
        ["the broadcast panel", () => broadcastPanelOpenStore.set(true)],
        [
            "Orbit",
            () => {
                modalVisibilityStore.set(true);
                sideWindowInFrontStore.set("orbit");
            },
        ],
        [
            "the chat over a full-screen window",
            () => {
                fullScreenCowebsite.set(true);
                chatVisibilityStore.set(true);
                windowInFrontStore.set("chat");
            },
        ],
    ])("brings Discover back from behind %s instead of closing it, where it was left", async (_name, cover) => {
        await opened();
        cover();
        expect(seen).toBe(false);

        toggleDiscover();
        expect(windows()).toHaveLength(1);
        expect(get(roomListVisibilityStore)).toBe(false);
        expect(get(menuVisiblilityStore)).toBe(false);
        expect(get(broadcastPanelOpenStore)).toBe(false);
        // No new destination: the search and the place in the list are kept.
        expect(get(destination)).toBeUndefined();
        expect(seen).toBe(true);
    });

    it("stays in front beside an open chat on a computer", async () => {
        await opened();
        chatVisibilityStore.set(true);
        expect(seen).toBe(true);
    });

    it("turns a window left on Yours to Discover", async () => {
        openYourArtifacts();
        drawn("yours");
        expect(seen).toBe(false);
        toggleDiscover();
        await vi.waitFor(() => expect(get(destination)).toBeDefined());
        expect(get(yoursAsked)).toBe(false);
        expect(windows()).toHaveLength(1);
    });

    it('asks for Yours from "All your artifacts"', () => {
        openYourArtifacts();
        expect(get(yoursAsked)).toBe(true);
    });
});
