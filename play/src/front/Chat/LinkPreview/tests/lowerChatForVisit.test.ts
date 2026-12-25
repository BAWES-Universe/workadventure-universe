import { beforeEach, describe, expect, it, vi } from "vitest";
import { get, type Writable } from "svelte/store";

const stores = vi.hoisted(() => ({
    scene: undefined as unknown,
    phone: undefined as unknown,
    rest: undefined as unknown,
}));
vi.mock("../../../Stores/GameSceneStore", async () => {
    const { writable } = await import("svelte/store");
    stores.scene = writable<unknown>(undefined);
    return { gameSceneStore: stores.scene };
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

describe("the phone's chat after Visit", () => {
    beforeEach(() => {
        (stores.phone as Writable<boolean>).set(true);
        scene().set({ room: "lobby" });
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

    it("leaves the chat beside the game alone", () => {
        (stores.phone as Writable<boolean>).set(false);
        lowerChatForVisit();
        expect(get(rest())).toBe("half");
    });
});
