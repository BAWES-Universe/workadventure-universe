/**
 * Guiding and going home, between the bots of this server (game #2406): what a Brick that talks can ask the manager for.
 *
 * A visiting Brick guides only its owner, so for anyone else it offers the room's own Brick: the offer is kept here until
 * that person taps "Go with" on the card, for a few minutes, and is good once.
 */
import type { BotClient } from '../client/BotClient';
import type { GuideTarget } from '../behaviors/GuideTrip';
import type { PositionInterface } from '../../play/src/front/Connection/ConnexionModels';
import type { BotAccessPerson, BrickLeaveAnswer } from './AdminApiService';

/** What a Brick's reply in its owner's chat carries about its visit: the game shows the line, or brings it along. */
export interface BrickVisitNote {
    did: 'left' | 'come';
    brickId: string;
    /** The room it left, for the line. */
    place?: string;
}

export interface GuideSeeker {
    userId: number;
    uuid: string | undefined;
    position: PositionInterface;
    /** Who Orbit's "may they chat with it" is asked about. */
    person: BotAccessPerson;
}

export interface RoomGuide {
    /** `busy`: a Brick of the room could, once it is done. */
    kind: 'free' | 'busy';
    botId: string;
    userId: number;
    name: string;
}

export interface BrickPort {
    /** The room's Brick that can take this person there, nearest first. Undefined: there is none. */
    findRoomGuide(asking: BotClient, seeker: GuideSeeker, target: GuideTarget): Promise<RoomGuide | undefined>;
    /** Keeps an offer of this guide for this person, and returns its id. */
    offerGuide(asking: BotClient, seeker: GuideSeeker, guide: RoomGuide, target: GuideTarget, arabic: boolean): string;
    /** The person tapped "Go with" on the card. */
    guideCome(guide: BotClient, userId: number, offerId: string): Promise<void>;
    /** This bot walking beside its owner, when it is on a map now. */
    visitOf(botId: string): { ownerUuid: string; roomUrl: string; client: BotClient } | undefined;
    /** A wait this Brick is under because a host asked it to leave. */
    waitOf(botId: string): BrickWait | undefined;
    /** Ends a visit for this asker (Orbit decides). `afterReplyTo`: it leaves the map once that player has been answered. */
    leave(botId: string, askerUuid: string, roomUrl: string, afterReplyTo?: number): Promise<BrickLeaveAnswer>;
    /** A reply to this player is out. */
    replied(botId: string, playerId: number): void;
}

export interface BrickWait {
    place: string;
    backAt: string;
    timeZone?: string | null;
    language: string | null;
}

export const GUIDE_OFFER_MS = 5 * 60_000;

export interface GuideOfferKept {
    botId: string;
    roomUrl: string;
    userId: number;
    uuid: string | undefined;
    target: GuideTarget;
    arabic: boolean;
    at: PositionInterface;
}

export class GuideOffers {
    private readonly offers = new Map<string, GuideOfferKept & { until: number; taken: boolean }>();

    add(offer: GuideOfferKept): string {
        const now = Date.now();
        for (const [id, kept] of this.offers) if (kept.until <= now) this.offers.delete(id);
        const id = crypto.randomUUID();
        this.offers.set(id, { ...offer, until: now + GUIDE_OFFER_MS, taken: false });
        return id;
    }

    /**
     * Takes an offer for the person it was made to, of the guide it names, once. `repeat`: they already took it (a second
     * tap); `gone`: ended, or never theirs.
     */
    take(id: string, by: { botId: string; roomUrl: string; userId: number; uuid: string | undefined }): GuideOfferKept | 'repeat' | 'gone' {
        const offer = this.offers.get(id);
        if (!offer || offer.until <= Date.now() || offer.botId !== by.botId || offer.roomUrl !== by.roomUrl) return 'gone';
        // The same person, by who they are when the guide knows it, else by their number in the room
        const same = by.uuid && offer.uuid ? by.uuid === offer.uuid : by.userId === offer.userId;
        if (!same) return 'gone';
        if (offer.taken) return 'repeat';
        offer.taken = true;
        return offer;
    }

    /** The guide left the map: its offers end. */
    forget(botId: string): void {
        for (const [id, offer] of this.offers) if (offer.botId === botId) this.offers.delete(id);
    }
}
