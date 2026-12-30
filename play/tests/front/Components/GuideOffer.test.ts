import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import type * as SvelteRuntime from "svelte";
import { GuideTripReason, GuideTripState } from "@workadventure/messages";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

const connection = vi.hoisted(() => ({ emitGuideCome: vi.fn() }));
const world = vi.hoisted(() => ({ users: undefined as unknown }));
vi.mock("../../../src/front/Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: () => ({ connection, allUsersInWorldStore: world.users }) },
}));
vi.mock("../../../src/front/Components/Guide/BrickFace.svelte", async () => ({
    default: (await import("../Chat/stubs/Empty.svelte")).default,
}));

import GuideOfferCard from "../../../src/front/Components/Guide/GuideOfferCard.svelte";
import {
    clearGuideOffers,
    GUIDE_OFFER_ANSWER_MS,
    GUIDE_OFFER_LIFETIME_MS,
    guideOfferAnswered,
    guideOfferStates,
    takeGuideOffer,
} from "../../../src/front/Stores/GuideOfferStore";
import { loadLocale } from "../../../src/i18n/i18n-util.sync";
import { setLocale } from "../../../src/i18n/i18n-svelte";

const users = writable(new Map([["nora", { spaceUserId: "room_7" }]]));
const news = (state: GuideTripState, tripId = "offer") => ({
    guide: 7,
    person: 1,
    tripId,
    state,
    reason: GuideTripReason.GUIDE_NO_REASON,
    place: "Tea Garden",
    x: 0,
    y: 0,
});

describe("the offer of the room's Brick (game #2406)", () => {
    let target: HTMLElement;
    let component: GuideOfferCard;

    const card = () => target.querySelector('[data-testid="guideOfferCard"]');
    const go = () => target.querySelector<HTMLButtonElement>('[data-testid="guideOfferGo"]');
    const text = () => card()?.textContent?.replace(/\s+/g, " ").trim();

    function show(at = Date.now()) {
        component = new GuideOfferCard({
            target,
            props: { offer: { offerId: "offer", guideUserId: 7, guideName: "Nora", at } },
        });
    }

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        world.users = users;
    });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        users.set(new Map([["nora", { spaceUserId: "room_7" }]]));
        clearGuideOffers();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component.$destroy();
        target.remove();
        vi.useRealTimers();
    });

    it("asks once however often Go with is tapped, and shows it was taken", async () => {
        show();
        await tick();
        expect(text()).toBe("Nora This room's Brick Go with Nora");

        const button = go();
        button?.click();
        button?.click();
        await tick();
        expect(connection.emitGuideCome).toHaveBeenCalledTimes(1);
        expect(connection.emitGuideCome).toHaveBeenCalledWith(7, "offer");

        expect(guideOfferAnswered(news(GuideTripState.GUIDE_COMING))).toBe(false);
        await tick();
        expect(text()).toBe("Nora You're going with Nora");
        expect(go()).toBeNull();
    });

    it("says the guide can't come when it refuses, or never answers", async () => {
        show();
        await tick();
        go()?.click();
        expect(guideOfferAnswered(news(GuideTripState.GUIDE_LEFT))).toBe(true);
        await tick();
        expect(text()).toBe("Nora Nora can't come right now");

        component.$destroy();
        clearGuideOffers();
        show();
        await tick();
        go()?.click();
        vi.advanceTimersByTime(GUIDE_OFFER_ANSWER_MS);
        await tick();
        expect(text()).toBe("Nora Nora can't come right now");
    });

    it("settles each of one guide's offers by its own answer, whichever comes first", () => {
        const offer = (offerId: string) => ({ offerId, guideUserId: 7, guideName: "Nora", at: Date.now() });
        show();
        takeGuideOffer(offer("first"), vi.fn());
        takeGuideOffer(offer("second"), vi.fn());
        const state = (id: string) => get(guideOfferStates).get(id);

        expect(guideOfferAnswered(news(GuideTripState.GUIDE_LEFT, "second"))).toBe(true);
        expect([state("first"), state("second")]).toEqual(["asking", "cant"]);
        expect(guideOfferAnswered(news(GuideTripState.GUIDE_COMING, "first"))).toBe(false);
        expect([state("first"), state("second")]).toEqual(["taken", "cant"]);
    });

    it("leaves an offer waiting on news of another trip of that guide, or of another guide", () => {
        show();
        go()?.click();
        expect(guideOfferAnswered(news(GuideTripState.GUIDE_LEFT, "another trip"))).toBe(false);
        expect(guideOfferAnswered({ ...news(GuideTripState.GUIDE_LEFT), guide: 8 })).toBe(false);
        expect(get(guideOfferStates).get("offer")).toBe("asking");
    });

    it("still settles on an answer that comes late", () => {
        show();
        go()?.click();
        vi.advanceTimersByTime(GUIDE_OFFER_ANSWER_MS);
        expect(get(guideOfferStates).get("offer")).toBe("cant");
        expect(guideOfferAnswered(news(GuideTripState.GUIDE_COMING))).toBe(false);
        expect(get(guideOfferStates).get("offer")).toBe("taken");
    });

    it("says it has ended after some minutes", async () => {
        show();
        await tick();
        vi.advanceTimersByTime(GUIDE_OFFER_LIFETIME_MS);
        await tick();
        expect(text()).toBe("Nora This offer has ended");
        expect(go()).toBeNull();
    });

    it("says it has ended once the guide has left the world", async () => {
        show();
        await tick();
        users.set(new Map());
        await tick();
        expect(text()).toBe("Nora This offer has ended");
    });
});
