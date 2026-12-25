import { beforeEach, describe, expect, it, vi } from "vitest";
import { get, type Writable } from "svelte/store";

const stores = vi.hoisted(() => ({
    scene: undefined as unknown,
    loaded: undefined as unknown,
    loading: undefined as unknown,
    phone: undefined as unknown,
    rest: undefined as unknown,
}));
vi.mock("../../../Stores/GameSceneStore", async () => {
    const { writable } = await import("svelte/store");
    stores.scene = writable<unknown>(undefined);
    stores.loaded = writable(true);
    return { gameSceneStore: stores.scene, gameSceneIsLoadedStore: stores.loaded };
});
vi.mock("../../../Stores/LoaderStore", async () => {
    const { writable } = await import("svelte/store");
    stores.loading = writable(false);
    return { loaderVisibleStore: stores.loading };
});
vi.mock("../../ChatSheetStore", async () => {
    const { writable } = await import("svelte/store");
    stores.phone = writable(true);
    stores.rest = writable("half");
    return { chatSheetLayoutStore: stores.phone, chatSheetSnapStore: stores.rest };
});

import { lowerChatForVisit } from "../lowerChatForVisit";

const scene = () => stores.scene as Writable<unknown>;
const rest = () => stores.rest as Writable<string>;
const loaded = () => stores.loaded as Writable<boolean>;
const loading = () => stores.loading as Writable<boolean>;

describe("the phone's chat after Visit", () => {
    beforeEach(() => {
        (stores.phone as Writable<boolean>).set(true);
        scene().set({ room: "lobby" });
        loaded().set(true);
        loading().set(false);
        rest().set("half");
    });

    it("drops, and drops again when arriving opens it at its usual height", () => {
        lowerChatForVisit();
        expect(get(rest())).toBe("peek");
        scene().set(undefined);
        scene().set({ room: "diwaniya" });
        rest().set("half");
        expect(get(rest())).toBe("peek");
        // Only once: after that the sheet goes where the person puts it
        rest().set("half");
        expect(get(rest())).toBe("half");
    });

    it("waits for a slow room to be on screen, however long after its scene is published", () => {
        vi.useFakeTimers();
        lowerChatForVisit();
        loaded().set(false);
        loading().set(true);
        scene().set({ room: "diwaniya" });
        vi.advanceTimersByTime(10_000);
        loaded().set(true);
        loading().set(false);
        rest().set("half");
        expect(get(rest())).toBe("peek");
        vi.useRealTimers();
    });

    it("drops a chat that opened again before the new scene was published", () => {
        lowerChatForVisit();
        scene().set(undefined);
        rest().set("half");
        scene().set({ room: "diwaniya" });
        expect(get(rest())).toBe("peek");
    });

    it("leaves the chat beside the game alone", () => {
        (stores.phone as Writable<boolean>).set(false);
        lowerChatForVisit();
        expect(get(rest())).toBe("half");
    });
});
