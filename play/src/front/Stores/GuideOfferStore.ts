import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { GuideTripState } from "@workadventure/messages";
import type { GuideTripMessage } from "@workadventure/messages";

/**
 * A Brick that cannot take you itself offers the room's Brick (game #2406): the card under its words. This file holds
 * what happened to each offer's button, and talks to nothing but what it is given.
 */
export interface GuideOffer {
    offerId: string;
    guideUserId: number;
    guideName: string;
    /** When it arrived here (Date.now()). */
    at: number;
}

/** open: the button. asking: tapped, no answer yet. taken: the guide is on the way. cant: it could not come. */
export type GuideOfferState = "open" | "asking" | "taken" | "cant";

/** How long the bot server keeps an offer: after this the card says it has ended. */
export const GUIDE_OFFER_LIFETIME_MS = 5 * 60_000;
/** How long a tap waits for the guide to answer. */
export const GUIDE_OFFER_ANSWER_MS = 10_000;

const states = writable<ReadonlyMap<string, GuideOfferState>>(new Map());
export const guideOfferStates: Readable<ReadonlyMap<string, GuideOfferState>> = { subscribe: states.subscribe };

/** The offers tapped and not answered yet, by offer id. One that waited too long stays: a late answer still settles it. */
const asking = new Map<string, { guide: number; timer: ReturnType<typeof setTimeout> }>();

function setState(offerId: string, state: GuideOfferState): void {
    states.update((all) => new Map(all).set(offerId, state));
}

function answered(offerId: string, state: GuideOfferState): void {
    clearTimeout(asking.get(offerId)?.timer);
    asking.delete(offerId);
    setState(offerId, state);
}

/** "Go with": sent once, however often it is tapped. */
export function takeGuideOffer(offer: GuideOffer, send: (guide: number, offerId: string) => void): void {
    if (get(states).has(offer.offerId)) return;
    setState(offer.offerId, "asking");
    asking.set(offer.offerId, {
        guide: offer.guideUserId,
        timer: setTimeout(() => setState(offer.offerId, "cant"), GUIDE_OFFER_ANSWER_MS),
    });
    send(offer.guideUserId, offer.offerId);
}

/**
 * A guide's news about a trip. Says yes to the offer it answers once it sets off; true when it was a refusal of an
 * offer just tapped, which the offer card says instead of a trip.
 */
export function guideOfferAnswered(message: GuideTripMessage): boolean {
    // The trip of an offer carries the offer's own id: one guide can have several offers waiting
    if (asking.get(message.tripId)?.guide !== message.guide) return false;
    const refused = message.state === GuideTripState.GUIDE_LEFT || message.state === GuideTripState.GUIDE_ENDED;
    answered(message.tripId, refused ? "cant" : "taken");
    return refused;
}

/** Leaving the room. */
export function clearGuideOffers(): void {
    for (const offer of asking.values()) clearTimeout(offer.timer);
    asking.clear();
    states.set(new Map());
}
