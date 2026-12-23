// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { Writable } from "svelte/store";
import { gameSceneStore } from "../../Stores/GameSceneStore";
import { incomingRingStore } from "../../Chat/Stores/RingStore";
import { installApp } from "../../Install/InstallWiring";
import VisitNotice from "./VisitNotice.svelte";

// The tests run Svelte's server build; the note needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
const who = vi.hoisted(() => ({ uuid: "me" }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: { getLocalUser: () => ({ uuid: who.uuid }) } }));
vi.mock("../../Chat/Stores/RingStore", async () => {
    const { writable } = await import("svelte/store");
    return { incomingRingStore: writable(undefined) };
});
vi.mock("../../Install/InstallWiring", async () => {
    const { writable } = await import("svelte/store");
    return { installApp: { cardVisibleStore: writable(false) } };
});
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
        who.uuid = "me";
        (incomingRingStore as Writable<unknown>).set(undefined);
        (installApp.cardVisibleStore as Writable<boolean>).set(false);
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
        expect(localStorage.getItem("visitNotice:bawes:me")).not.toBeNull();
        component?.$destroy();
        document.body.innerHTML = "";
        mount();
        await enter("https://play.example/@/bawes/office/lobby");
        expect(note()).toBeNull();
    });

    it("shows again for another universe, and never for a room that belongs to none", async () => {
        localStorage.setItem("visitNotice:bawes:me", "1");
        mount();
        await enter("https://play.example/_/global/maps.example/map.tmj");
        expect(note()).toBeNull();
        await enter("https://play.example/@/other/office/lobby");
        expect(note()).not.toBeNull();
    });

    it("tells the next person on a shared browser too", async () => {
        localStorage.setItem("visitNotice:bawes:me", "1");
        who.uuid = "someone-else";
        mount();
        await enter("https://play.example/@/bawes/office/lobby");
        expect(note()).not.toBeNull();
    });

    it("waits while a call is coming in or the install card is up", async () => {
        const ring = incomingRingStore as Writable<unknown>;
        const card = installApp.cardVisibleStore as Writable<boolean>;
        mount();
        ring.set({ ringId: "r1" });
        await enter("https://play.example/@/bawes/office/lobby");
        expect(note()).toBeNull();
        ring.set(undefined);
        card.set(true);
        await tick();
        expect(note()).toBeNull();
        card.set(false);
        await tick();
        expect(note()).not.toBeNull();
    });
});
