import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";

const openArtifactFromCard = vi.hoisted(() => vi.fn());
vi.mock("../../Artifacts/openArtifact", () => ({ openArtifactFromCard }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import { savedCopyStore, tellCopySaved } from "../../Stores/SavedCopyStore";
import SavedCopyToast from "./SavedCopyToast.svelte";

const card = (id: string) => ({ id, title: "Quests board", version: 1, kind: "markdown" as const, maker: "Scout" });
const byId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe("The line about a copy saved after its window was closed", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        savedCopyStore.set(undefined);
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    it("says where it is and opens it only when asked", async () => {
        const view = new SavedCopyToast({ target: document.body });
        tellCopySaved(card("a"));
        await tick();
        expect(byId("savedCopyToast")?.textContent).toContain("Copy saved in Your artifacts");
        expect(openArtifactFromCard).not.toHaveBeenCalled();
        byId("savedCopyOpen")?.click();
        expect(openArtifactFromCard).toHaveBeenCalledWith(card("a"), undefined);
        expect(get(savedCopyStore)).toBeUndefined();
        view.$destroy();
    });

    it("can be put away, and does not come back for that copy", async () => {
        const view = new SavedCopyToast({ target: document.body });
        tellCopySaved(card("b"));
        await tick();
        byId("savedCopyClose")?.click();
        tellCopySaved(card("b"));
        expect(get(savedCopyStore)).toBeUndefined();
        expect(openArtifactFromCard).not.toHaveBeenCalled();
        view.$destroy();
    });
});
