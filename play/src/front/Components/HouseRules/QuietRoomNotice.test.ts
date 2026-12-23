import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { HouseRules } from "@workadventure/messages";

// The tests run Svelte's server build, where onMount does nothing; the card needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../i18n/i18n-svelte", async () => (await import("../Woka/tests/i18nStub")).i18nStub);
vi.mock("svelte/transition", () => ({ fly: () => ({ duration: 0 }) }));

import { settle } from "../Woka/tests/i18nStub";
import { houseRulesStore } from "../../Chat/Stores/HouseRulesStore";
import QuietRoomNotice from "./QuietRoomNotice.svelte";

const rules: HouseRules = {
    roomName: "Library",
    worldName: "Bawes",
    universeName: "Nebula",
    setBy: "world",
    rings: "off",
    ringsMembersOf: "",
    friendRequests: "members",
    friendRequestsMembersOf: "Nebula",
    findByNameOff: true,
    hideRoomName: false,
    elsewhere: "friends",
    ringsBy: "room",
    friendRequestsBy: "universe",
    findByNameBy: "world",
    hideRoomNameBy: "",
};

describe("the house rules card", () => {
    let component: QuietRoomNotice | undefined;
    let target: HTMLDivElement;

    afterEach(() => {
        component?.$destroy();
        target.remove();
    });

    async function open(value: HouseRules): Promise<HTMLElement> {
        houseRulesStore.attach({ queryHouseRules: () => Promise.resolve(value) });
        target = document.body.appendChild(document.createElement("div"));
        component = new QuietRoomNotice({ target });
        await settle();
        target.querySelector<HTMLButtonElement>('[data-testid="quietRoomRules"]')?.click();
        await tick();
        const card = target.querySelector<HTMLElement>('[data-testid="houseRulesCard"]');
        expect(card).not.toBeNull();
        return card as HTMLElement;
    }

    const sources = (card: HTMLElement) =>
        [...card.querySelectorAll('[data-testid="houseRuleSource"]')].map((line) => line.textContent?.trim());

    it("says under each rule which level it comes from", async () => {
        const card = await open(rules);
        expect(sources(card)).toEqual([
            "chat.houseRules.fromRoom",
            'chat.houseRules.fromUniverse {"name":"Nebula"}',
            'chat.houseRules.fromWorld {"name":"Bawes"}',
        ]);
        // The one line for the whole card would be wrong here: only the room is named under the title.
        expect(card.textContent).not.toContain("chat.houseRules.setBy");
        expect(card.querySelector("h2 + span")?.textContent?.trim()).toBe("Library");
    });

    it("keeps the one line under the title for an Orbit that says no levels", async () => {
        const card = await open({
            ...rules,
            ringsBy: "",
            friendRequestsBy: "",
            findByNameBy: "",
        });
        expect(sources(card)).toEqual([]);
        expect(card.textContent).toContain('chat.houseRules.setByWorld {"room":"Library","name":"Bawes"}');
    });
});
