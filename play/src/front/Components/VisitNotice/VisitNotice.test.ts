// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { gameSceneStore } from "../../Stores/GameSceneStore";
import VisitNotice from "./VisitNotice.svelte";

// The tests run Svelte's server build; the note needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    return {
        default: readable({
            notification: { visitSeen: () => "They can see your visit.", visitSeenOk: () => "Got it" },
        }),
    };
});

const note = () => document.querySelector('[data-testid="visitNotice"]');
const press = () => document.querySelector<HTMLButtonElement>('[data-testid="visitNoticeClose"]')?.click();
const enter = async (roomUrl: string | undefined) => {
    gameSceneStore.set(roomUrl ? ({ roomUrl } as never) : undefined);
    await tick();
};

describe("the note that a universe can see who visited", () => {
    let component: VisitNotice | undefined;
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        gameSceneStore.set(undefined);
        localStorage.clear();
        document.body.innerHTML = "";
    });

    function mount() {
        const target = document.createElement("div");
        document.body.append(target);
        component = new VisitNotice({ target });
    }

    it("shows in a universe's room until closed, then not again for that universe", async () => {
        mount();
        expect(note()).toBeNull();

        await enter("https://play.example/@/bawes/office/lobby");
        expect(note()?.textContent).toContain("They can see your visit.");

        press();
        await enter("https://play.example/@/bawes/office/kitchen");
        expect(localStorage.getItem("visitNotice:bawes")).not.toBeNull();
        component?.$destroy();
        document.body.innerHTML = "";
        mount();
        await enter("https://play.example/@/bawes/office/lobby");
        expect(note()).toBeNull();
    });

    it("shows again for another universe, and never for a room that belongs to none", async () => {
        localStorage.setItem("visitNotice:bawes", "1");
        mount();
        await enter("https://play.example/_/global/maps.example/map.tmj");
        expect(note()).toBeNull();
        await enter("https://play.example/@/other/office/lobby");
        expect(note()).not.toBeNull();
    });
});
