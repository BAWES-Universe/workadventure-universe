import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const areas = new Map<string, { id: string; properties: unknown[] }>();

vi.mock("../../../../Phaser/Game/GameManager", () => {
    const map = { getGameMap: () => ({ getGameMapAreas: () => ({ getAreas: () => areas }) }) };
    return { gameManager: { getCurrentGameScene: () => map, tryGetCurrentGameScene: () => map } };
});
vi.mock("../../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { inputFormFocusStore: writable(false) };
});
vi.mock("../../../../Connection/ConnectionManager", () => ({ connectionManager: {} }));
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const { loadLocale } = await import("../../../../../i18n/i18n-util.sync");
    const { i18nObject } = await import("../../../../../i18n/i18n-util");
    loadLocale("en-US");
    const LL = readable(i18nObject("en-US"));
    return { LL, default: LL, locale: readable("en-US") };
});

import ListenerMegaphonePropertyEditor from "../ListenerMegaphonePropertyEditor.svelte";

const property = { id: "seats", type: "listenerMegaphone" as const, speakerZoneName: "", chatEnabled: false };

describe("the Audience page", () => {
    let target: HTMLElement;
    let editor: ListenerMegaphonePropertyEditor | undefined;

    afterEach(() => {
        editor?.$destroy();
        target.remove();
        areas.clear();
    });

    async function open() {
        target = document.createElement("div");
        document.body.appendChild(target);
        editor = new ListenerMegaphonePropertyEditor({ target, props: { property: { ...property } } });
        await tick();
    }

    const text = (testId: string) => target.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim();
    const select = () => target.querySelector<HTMLSelectElement>("select#speakerZoneSelector") as HTMLSelectElement;

    it("says there is no Stage yet when the map has none", async () => {
        await open();
        expect(text("audience-no-stage")).toBe(
            "There’s no Stage on this map yet. Add a Stage area first, then pick it here."
        );
        expect(select().disabled).toBe(true);
        expect([...select().options].map((option) => option.label)).toEqual(["No Stage yet"]);
        expect(text("audience-pairing-note")).toBeUndefined();
    });

    it("explains the pairing and which links play", async () => {
        areas.set("hall", {
            id: "hall",
            properties: [{ id: "s", type: "speakerMegaphone", name: "Town hall", chatEnabled: false }],
        });
        await open();
        expect(text("audience-pairing-note")).toBe("People here see and hear whoever is on the Stage.");
        expect(text("waitingLink-hint")).toBe(
            "YouTube and Google Slides, Docs or Sheets play here. Other sites only if they allow it."
        );
        expect(text("chatShared-note")).toBe("The Stage and its Audience share one chat.");
        expect(select().disabled).toBe(false);
        expect([...select().options].map((option) => option.label)).toEqual(["Town hall"]);
    });
});
