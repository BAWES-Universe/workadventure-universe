import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const game = vi.hoisted(() => ({ userCanEdit: true }));
const orbit = vi.hoisted(() => ({ canOpen: true, requestOrbitPage: vi.fn(() => true) }));
vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: () => ({ connection: game }) },
}));
vi.mock("../../external-modules/admin-api/index", () => ({
    canOpenOrbit: () => orbit.canOpen,
    requestOrbitPage: orbit.requestOrbitPage,
}));
vi.mock("../../Stores/MapEditorStore", () => ({ mapEditorModeStore: { switchMode: vi.fn() } }));
vi.mock("../../Stores/MobileLayoutStore", async () => ({
    mobileLayoutStore: (await import("svelte/store")).writable(false),
}));
vi.mock("../../Stores/MenuStore", async () => ({
    adminDashboardActivatedStore: (await import("svelte/store")).writable(true),
}));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import { leaveYourPlace, showYourPlace, yourPlaceStore } from "../../Stores/YourPlaceStore";
import YourPlaceCard from "./YourPlaceCard.svelte";

const ROOM = "https://play.example.test/@/sara/main/my-place";

async function card(tags: string[] = ["place-owner", "place-members-only"]) {
    showYourPlace(ROOM, tags);
    const component = new YourPlaceCard({ target: document.body });
    await tick();
    const button = (label: string) =>
        [...document.body.querySelectorAll("button")].find(
            (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === label
        );
    return { component, button };
}

describe("the card in your own place", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    afterEach(() => {
        document.body.innerHTML = "";
        localStorage.clear();
        leaveYourPlace();
        game.userCanEdit = true;
        orbit.canOpen = true;
        orbit.requestOrbitPage.mockClear();
    });

    it("sends this room's address to Orbit to invite people", async () => {
        const { component, button } = await card();
        button("Invite people")?.click();
        expect(orbit.requestOrbitPage).toHaveBeenCalledWith("room-members", { roomPath: "/@/sara/main/my-place" });
        component.$destroy();
    });

    it("offers Edit only to someone who can edit, and no invite where Orbit cannot be opened", async () => {
        game.userCanEdit = false;
        orbit.canOpen = false;
        const { component, button } = await card();
        expect(button("Edit")).toBeUndefined();
        expect(button("Invite people")).toBeUndefined();
        expect(button("Close")).toBeDefined();
        component.$destroy();
    });

    it("says members only only when the room is, and closes", async () => {
        const open = await card(["place-owner"]);
        expect(document.body.textContent).toContain("This is your place");
        expect(document.body.textContent).not.toContain("Members only");
        open.component.$destroy();
        document.body.innerHTML = "";

        const closed = await card();
        expect(document.body.textContent).toContain("Members only");
        closed.button("Close")?.click();
        expect(get(yourPlaceStore)).toBeUndefined();
        closed.component.$destroy();
    });
});
