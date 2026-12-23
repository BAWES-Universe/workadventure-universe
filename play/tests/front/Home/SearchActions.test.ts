import { describe, expect, it, vi } from "vitest";
import type { SearchAction } from "../../../src/front/Home/SearchActions";
import { findActions } from "../../../src/front/Home/SearchActions";

vi.mock("../../../src/front/Chat/Bricks/NewBrickDialog.svelte", () => ({ default: {} }));
vi.mock("../../../src/front/Artifacts/openYourArtifacts", () => ({}));
vi.mock("../../../src/front/Chat/Bricks/Apps/OpenApps", () => ({}));
vi.mock("../../../src/front/Chat/Bricks/OpenUsage", () => ({}));
vi.mock("../../../src/front/Chat/Components/Header/startNewChat", () => ({}));
vi.mock("../../../src/front/Components/ActionBar/MenuIcons/ProfileActions", () => ({}));
vi.mock("../../../src/front/external-modules/admin-api/index", () => ({}));
vi.mock("../../../src/front/Stores/MenuStore", async () => {
    const { readable } = await import("svelte/store");
    return { inviteUserActivated: readable(false), SubMenusInterface: {} };
});
vi.mock("../../../src/front/Home/HomeTabs", () => ({}));
vi.mock("../../../src/front/Home/OrbitReach", async () => {
    const { readable } = await import("svelte/store");
    return { orbitInReachStore: readable(false) };
});

const action = (title: string, words: string): SearchAction => ({ id: title, title, words, hint: "", run: () => {} });
const actions = [
    action("Your avatar", "change look clothes"),
    action("Change your name", "nickname"),
    action("Language", "arabic café"),
];
const found = (query: string, most?: number) => findActions(actions, query, most).map(({ title }) => title);

describe("findActions", () => {
    it("finds what is called so before what is only described so", () => {
        expect(found("change")).toEqual(["Change your name", "Your avatar"]);
    });

    it("needs every word, in any order, from their start", () => {
        expect(found("name change")).toEqual(["Change your name"]);
        expect(found("ange")).toEqual([]);
    });

    it("does without accents and capitals, and finds nothing for nothing", () => {
        expect(found("CAFE")).toEqual(["Language"]);
        expect(found("   ")).toEqual([]);
    });

    it("gives as many as asked for", () => {
        expect(found("change", 1)).toHaveLength(1);
    });
});
