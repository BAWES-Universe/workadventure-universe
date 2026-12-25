/**
 * One trip with a guide: one Brick takes one person (the asker) to one place (an area or a person).
 *
 * COMING while it walks up to an asker who is not beside it (one who invited it from across the room), GOING while they
 * come along, WAITING when they stop, ARRIVED once it got there (it stays with them until they leave), and LEFT or ENDED
 * when the trip is over early. The asker's screen is told each change with a GuideTripMessage.
 */
import { GuideTripReason, GuideTripState } from '@workadventure/messages';
import type { PositionInterface } from '../../play/src/front/Connection/ConnexionModels';
import type { BotClient } from '../client/BotClient';

export interface GuideAsker {
    userId: number;
    /** They wrote in Arabic: the Brick's words over its head are Arabic too. */
    arabic: boolean;
    /** Where they stand, for a guide that may not see them yet. */
    at?: PositionInterface;
    /** The id of the offer they accepted: the trip goes by it, so their screen knows it is the one they asked for. */
    tripId?: string;
}

export interface GuideTarget {
    type: 'person' | 'area';
    name: string;
    position: PositionInterface;
    /** A person target is followed as they move. */
    userId?: number;
}

/** Whose Brick this is: their call always wins. A visiting Brick guides nobody else. */
export interface GuideOwner {
    uuid: string;
    name?: string;
    visiting: boolean;
}

/** What the trip needs from the behavior that walks it. */
export interface GuideHost {
    bot: BotClient;
    owner(): GuideOwner | undefined;
    /** How long it waits for the asker (a Limit). */
    waitMs(): number;
    /** Whether this person is in a bubble with the Brick. */
    inBubble(userId: number): boolean;
    /** The people, no bots, in a bubble with the Brick besides this one. */
    othersInBubble(userId: number): number[];
    /** Whether someone other than this person is talking with the Brick. */
    talkingWithOthers(userId: number): boolean;
    face(position: PositionInterface): void;
    /** Whether an arrival message is still being made. */
    isSendingArrival(): boolean;
    sendArrival(target: GuideTarget, askerId: number): void;
    /** It got there: stop leading. The trip goes on while the Brick stays. */
    arrived(): void;
    /** Whether it stands somewhere it would have to walk back from. */
    awayFromSpot(): boolean;
    /** The trip is over. `goHome`: the Brick goes back to where it was. */
    over(goHome: boolean): void;
}

/** It stops to wait once the asker is further than this. */
export const GUIDE_WAIT_DISTANCE = 160;
/** Stood still this long in its bubble, the asker is ready to go on. */
export const GUIDE_STILL_MS = 1_000;
/** How long it waits for the asker to take the follow again before it goes anyway. */
export const GUIDE_FOLLOW_ANSWER_MS = 2_000;
/** Out of the bubble this long is really out: a bubble that is remade while walking is back at once. */
const LEFT_BUBBLE_MS = 1_500;
/** A follower who lags this far behind is held for: it stands still until they are within GUIDE_RESUME_DISTANCE. */
export const GUIDE_HOLD_DISTANCE = 128;
export const GUIDE_RESUME_DISTANCE = 80;
/** How long a lagging follower may go without coming closer, and how long it lets them close in at the target. */
export const GUIDE_CATCH_UP_MS = 2_000;
/** Less than this is not coming closer. */
const CLOSER_STEP = 8;
const TILE = 32;
/** At the target, a follower this close has arrived with it. */
export const GUIDE_ARRIVE_WITH_DISTANCE = 64;
/** Once there, the asker further than this has walked off (the same as a summon). */
const WALKED_OFF_DISTANCE = 200;
const ARRIVE_DISTANCE = 50;
/** A place that cannot be stood on (a table in the middle of a room) is reached from this close. */
const ARRIVE_BLOCKED_DISTANCE = 96;
/** A person target that moved this far (two tiles) from where the path goes is looked for again. */
const REPATH_DISTANCE = 64;
const RETRIES = 3;
export const GUIDE_RETRY_MS = 1_000;
const PLACE_MAX = 100;

const WORDS = {
    waiting: () => ({ en: "Take your time, I'm here", ar: 'على راحتك، أنا هنا' }),
    arrived: (place: string) => ({ en: `Here we are: ${place}`, ar: `وصلنا: ${place}` }),
    calledBack: (owner: string | undefined) =>
        owner
            ? { en: `${owner} needs me, sorry!`, ar: `عليّ العودة إلى ${owner}، عذرًا!` }
            : { en: 'I have to go, sorry!', ar: 'عليّ الذهاب، عذرًا!' },
    waited: () => ({ en: "I'll head back now", ar: 'سأعود الآن' }),
    blocked: () => ({ en: "I can't find a way there", ar: 'لا أجد طريقًا إلى هناك' }),
};

type Phase = 'starting' | 'coming' | 'going' | 'waiting' | 'arrived' | 'over';

const distance = (a: PositionInterface, b: PositionInterface): number => Math.hypot(a.x - b.x, a.y - b.y);

export class GuideTrip {
    private phase: Phase = 'starting';
    private readonly tripId: string;
    /** While it comes to the asker: the closest it has been, and since when. */
    private approach: { gap: number; since: number } | null = null;
    /** Whether the asker was ever seen while coming: one seen and then gone has left. */
    private seenAsker = false;
    private readonly askerUuid: string | undefined;
    /** Whether the asker's Woka is walking behind, as the server said. */
    private following = false;
    private askerAt: PositionInterface | null = null;
    private stillSince = Date.now();
    private waitingSince = 0;
    /** The furthest the asker has been during this wait. */
    private widestGap = 0;
    /** When the forced follow was sent again, while its answer is awaited. */
    private askedAgainAt: number | null = null;
    private joinedBubble = false;
    private outOfBubbleSince: number | null = null;
    private searching = false;
    private pathGoal: PositionInterface | null = null;
    private stoppedAt: number | null = null;
    private tries = 0;
    private triedFrom: PositionInterface | null = null;
    private arrivalMessageDue = false;
    /** While it stands for a lagging follower: the closest they have come, and since when. */
    private holding: { gap: number; since: number } | null = null;
    private atTargetSince: number | null = null;
    /** Once there: since when nobody has been in its bubble. */
    private emptySince: number | null = null;

    constructor(private host: GuideHost, private readonly asker: GuideAsker, private readonly target: GuideTarget) {
        this.tripId = asker.tripId ?? crypto.randomUUID();
        this.askerUuid = host.bot.getPlayerInfo(asker.userId)?.uuid;
    }

    /** Still walking or waiting: not there yet, and not over. */
    isUnderWay(): boolean {
        return this.phase === 'starting' || this.phase === 'coming' || this.phase === 'going' || this.phase === 'waiting';
    }

    isAsker(uuid: string, userId: number | undefined): boolean {
        return uuid === this.askerUuid || userId === this.asker.userId;
    }

    /** Where it is taking them. */
    place(): string {
        return this.target.name;
    }

    /** The behavior was rebuilt (a settings save): the trip goes on in the new one. */
    moveTo(host: GuideHost): void {
        this.host = host;
        this.joinedBubble = false;
        this.outOfBubbleSince = null;
        this.emptySince = null;
    }

    /**
     * Sets off: walks up to an asker who is not beside it, then finds the way, tells the asker's screen and asks them to
     * follow. False when there is no way at all, and nothing has been said or sent then.
     */
    async begin(): Promise<boolean> {
        const bot = this.host.bot;
        const asker = bot.getPlayerInfo(this.asker.userId)?.position ?? this.asker.at;
        if (asker && !this.isBeside(asker)) {
            this.phase = 'coming';
            this.approach = { gap: distance(bot.getState().getPosition(), asker), since: Date.now() };
            this.send(GuideTripState.GUIDE_COMING);
            // They may be further than it sees
            bot.lookAcrossTheRoom?.();
            await this.search(asker);
            return true;
        }
        return this.setOff();
    }

    private async setOff(): Promise<boolean> {
        const bot = this.host.bot;
        const from = this.phase;
        const near = distance(bot.getState().getPosition(), this.target.position) < ARRIVE_DISTANCE;
        const found = near || (await this.search());
        // Over (stopped, called back, another trip) while the way was being looked for: nothing more to say or send
        if (this.phase !== from) return true;
        if (!found) return false;
        this.phase = 'going';
        this.joinedBubble = false;
        this.outOfBubbleSince = null;
        this.stoppedAt = null;
        this.tries = 0;
        if (near) return true;
        this.send(GuideTripState.GUIDE_GOING);
        this.askToFollow([this.asker.userId]);
        this.askTheOthers();
        return true;
    }

    private isBeside(asker: PositionInterface): boolean {
        return (
            this.host.inBubble(this.asker.userId) ||
            distance(this.host.bot.getState().getPosition(), asker) <= GUIDE_ARRIVE_WITH_DISTANCE
        );
    }

    /** One tick of coming: after them as they move, until it is beside them or has long stopped getting nearer. */
    private come(now: number): void {
        const bot = this.host.bot;
        const seen = bot.getPlayerInfo(this.asker.userId)?.position;
        if (seen) this.seenAsker = true;
        else if (this.seenAsker) {
            this.finish('asker_gone', true);
            return;
        }
        const asker = seen ?? this.asker.at!;
        if (this.isBeside(asker)) {
            if (!this.searching) void this.setOffFromAsker();
            return;
        }
        const gap = distance(bot.getState().getPosition(), asker);
        if (!this.approach || gap <= this.approach.gap - CLOSER_STEP) this.approach = { gap, since: now };
        else if (now - this.approach.since >= this.host.waitMs()) {
            this.leave(GuideTripReason.GUIDE_BLOCKED);
            return;
        }
        if (this.searching) return;
        const moved = this.pathGoal && distance(this.pathGoal, asker) > REPATH_DISTANCE;
        if (bot.getIsFollowingPath() && !moved) {
            this.stoppedAt = null;
            return;
        }
        // A path that ended short is looked for again after a moment
        this.stoppedAt ??= now;
        if (!moved && now - this.stoppedAt < GUIDE_RETRY_MS) return;
        this.stoppedAt = null;
        void this.search(asker);
    }

    private async setOffFromAsker(): Promise<void> {
        this.standStill();
        if (!(await this.setOff())) this.leave(GuideTripReason.GUIDE_BLOCKED);
    }

    /** Every tick of the behavior. */
    tick(): void {
        if (this.phase === 'starting' || this.phase === 'over') return;
        const now = Date.now();
        const bot = this.host.bot;
        if (this.phase === 'coming') {
            this.come(now);
            return;
        }
        const asker = bot.getPlayerInfo(this.asker.userId);
        if (!asker) {
            // Once there, it stays while someone else is still talking with it
            if (this.phase === 'arrived' && this.host.talkingWithOthers(this.asker.userId)) return;
            this.finish('asker_gone', true);
            return;
        }
        if (!this.askerAt || distance(this.askerAt, asker.position) > 2) {
            if (this.askerAt) this.stillSince = now;
            this.askerAt = { ...asker.position };
        }
        const inBubble = this.host.inBubble(this.asker.userId);
        if (inBubble) {
            this.joinedBubble = true;
            this.outOfBubbleSince = null;
        } else if (this.joinedBubble) {
            this.outOfBubbleSince ??= now;
        }
        const leftBubble = this.outOfBubbleSince !== null && now - this.outOfBubbleSince >= LEFT_BUBBLE_MS;
        const gap = distance(bot.getState().getPosition(), asker.position);

        if (this.phase === 'arrived') {
            this.stay(gap, now);
            return;
        }
        if (this.target.userId !== undefined) {
            const person = bot.getPlayerInfo(this.target.userId);
            if (!person) {
                this.leave(GuideTripReason.GUIDE_TARGET_GONE);
                return;
            }
            this.target.position = { ...person.position };
        }
        if (this.phase === 'going') {
            this.lead(asker.position, gap, leftBubble, now);
            return;
        }

        this.host.face(asker.position);
        this.widestGap = Math.max(this.widestGap, gap);
        if (now - this.waitingSince >= this.host.waitMs()) {
            this.leave(GuideTripReason.GUIDE_WAITED);
        } else if (this.following) {
            // Held for and stalled: they never stopped following, so there is nothing to ask. Asking again would get no
            // answer, as their game ignores a follow request while it follows.
            if (gap <= GUIDE_RESUME_DISTANCE) this.goOn();
        } else if (this.askedAgainAt !== null) {
            if (gap > GUIDE_WAIT_DISTANCE) this.askedAgainAt = null;
            else if (now - this.askedAgainAt >= GUIDE_FOLLOW_ANSWER_MS) this.goOn();
        } else if (
            // One who accepted its offer may stay in another bubble, and is asked from there once close again
            (inBubble || (this.asker.tripId !== undefined && gap <= GUIDE_WAIT_DISTANCE)) &&
            this.cameBack(gap) &&
            now - this.stillSince >= GUIDE_STILL_MS &&
            now - this.waitingSince >= GUIDE_STILL_MS
        ) {
            this.askedAgainAt = now;
            this.askToFollow([this.asker.userId]);
        }
    }

    /**
     * Whether someone who let go is coming back, and did not just shift about: a tile closer than their furthest, or
     * beside the Brick after coming closer, or on it (Keep going walks them there, from however near they stood).
     */
    private cameBack(gap: number): boolean {
        return (
            gap <= this.widestGap - TILE ||
            (gap <= TILE && gap <= this.widestGap - CLOSER_STEP) ||
            gap <= CLOSER_STEP
        );
    }

    /** The server says this person walks behind the Brick now. */
    followed(userId: number): void {
        if (userId !== this.asker.userId) return;
        this.following = true;
        if (this.phase === 'waiting' && this.askedAgainAt !== null) this.goOn();
    }

    /** The server says this person stopped following. */
    unfollowed(userId: number): void {
        // Not yet following: the echo of the Brick's own abort, from before this trip
        if (userId !== this.asker.userId || !this.following) return;
        this.following = false;
        const asker = this.host.bot.getPlayerInfo(this.asker.userId);
        if (this.phase !== 'going' || !asker) return;
        const gap = distance(this.host.bot.getState().getPosition(), asker.position);
        if (this.atTargetSince !== null && gap <= GUIDE_WAIT_DISTANCE) this.arrive(asker.position);
        else this.wait(asker.position);
    }

    /** The asker pressed Stop. */
    stop(tripId: string): void {
        if (tripId !== this.tripId || !this.isUnderWay()) return;
        this.send(GuideTripState.GUIDE_ENDED);
        this.finish('stopped', true);
    }

    /** The owner called the Brick: it says so and goes to them. */
    calledBack(): void {
        const owner = this.host.owner();
        // The owner it was guiding calls it: it is not leaving them, so there is nothing to tell them
        const own = owner?.uuid === this.askerUuid;
        if (!own) {
            const inRoom = owner && this.host.bot.getAllPeople().find((person) => person.uuid === owner.uuid)?.name;
            this.say(WORDS.calledBack(inRoom || owner?.name));
        }
        if (this.isUnderWay()) {
            if (own) this.send(GuideTripState.GUIDE_ENDED);
            else this.send(GuideTripState.GUIDE_LEFT, GuideTripReason.GUIDE_CALLED_BACK);
        }
        this.finish('called_back', false);
    }

    /** Another trip takes this one's place, or the Brick can no longer walk it. */
    cancel(newAskerId?: number): void {
        // Their own new trip takes the bar over, unless it turns out there is no way: so this one's bar goes now
        if (this.isUnderWay()) {
            this.send(newAskerId === this.asker.userId ? GuideTripState.GUIDE_ENDED : GuideTripState.GUIDE_LEFT);
        }
        this.finish('replaced', false);
    }

    /** Got there and nobody is with it: the trip goes without a word, for whoever calls it next. */
    release(): void {
        this.finish('released', false);
    }

    /** There is no way to the place. Away from its spot, it stays with them as after arriving, and goes back then. */
    giveUp(): void {
        if (this.phase !== 'starting') return;
        if (!this.host.awayFromSpot()) {
            this.finish('no_way', false);
            return;
        }
        this.log('no_way');
        this.phase = 'arrived';
        this.host.arrived();
    }

    /** The connection is gone: the server tells the asker. */
    drop(): void {
        this.log('disconnected');
        this.phase = 'over';
    }

    /** One tick of going: walking, holding for them, or letting them close in at the target. */
    private lead(asker: PositionInterface, gap: number, leftBubble: boolean, now: number): void {
        const there = this.isThere();
        if (!there && this.atTargetSince !== null) {
            // The person it is taking them to moved on
            this.atTargetSince = null;
            this.holding = null;
            void this.search();
            return;
        }
        // Someone who does not walk behind it is waited for as soon as they are away. A follower's bubble may break
        // while they walk, so for them only lagging counts.
        if (!this.following && (gap > GUIDE_WAIT_DISTANCE || (!there && leftBubble))) this.wait(asker);
        else if (there) this.closeIn(asker, gap, now);
        else if (this.following && (this.holding || gap > GUIDE_HOLD_DISTANCE)) this.holdFor(asker, gap, now);
        else this.walk(now);
    }

    /** At the target it stands and they go on following, until they are beside it or have had long enough. */
    private closeIn(asker: PositionInterface, gap: number, now: number): void {
        if (this.atTargetSince === null) {
            this.atTargetSince = now;
            this.holding = null;
            this.standStill();
        }
        this.host.face(asker);
        const longEnough = now - this.atTargetSince >= GUIDE_CATCH_UP_MS;
        if (gap <= GUIDE_ARRIVE_WITH_DISTANCE || (longEnough && gap <= GUIDE_WAIT_DISTANCE)) this.arrive(asker);
        else if (gap > GUIDE_WAIT_DISTANCE && this.stalled(gap, now)) this.wait(asker);
    }

    private holdFor(asker: PositionInterface, gap: number, now: number): void {
        if (gap <= GUIDE_RESUME_DISTANCE) {
            this.holding = null;
            this.stoppedAt = null;
            void this.search();
            return;
        }
        // The path goes too: one that is still there would be walked on
        if (!this.holding) this.standStill();
        if (this.stalled(gap, now)) this.wait(asker);
        else this.host.face(asker);
    }

    /** Whether they have gone too long without coming closer. Each step closer gives them that long again. */
    private stalled(gap: number, now: number): boolean {
        if (!this.holding || gap <= this.holding.gap - CLOSER_STEP) {
            this.holding = { gap, since: now };
            return false;
        }
        return now - this.holding.since >= GUIDE_CATCH_UP_MS;
    }

    private standStill(): void {
        this.host.bot.cancelPathfinding();
        this.host.bot.stopAndUpdate();
    }

    private stay(gap: number, now: number): void {
        this.sendArrivalIfDue();
        const others = this.host.talkingWithOthers(this.asker.userId);
        if (others || this.host.inBubble(this.asker.userId)) this.emptySince = null;
        else this.emptySince ??= now;
        const leftEmpty =
            this.emptySince !== null &&
            now - this.emptySince >= this.host.waitMs() &&
            !this.arrivalMessageDue &&
            !this.host.isSendingArrival();
        // Walking off goes by distance alone: a bubble often breaks while they walk up, though they are right there
        if (leftEmpty || (gap > WALKED_OFF_DISTANCE && !others)) this.finish('released', true);
    }

    private isThere(): boolean {
        const bot = this.host.bot;
        const away = distance(bot.getState().getPosition(), this.target.position);
        if (away < ARRIVE_DISTANCE) return true;
        return (
            away < ARRIVE_BLOCKED_DISTANCE &&
            !bot.getIsFollowingPath() &&
            !this.searching &&
            !bot.isWalkable(this.target.position)
        );
    }

    private walk(now: number): void {
        const bot = this.host.bot;
        if (this.searching) return;
        if (bot.getIsFollowingPath()) {
            this.stoppedAt = null;
            if (this.pathGoal && distance(this.pathGoal, this.target.position) > REPATH_DISTANCE) void this.search();
            return;
        }
        if (this.stoppedAt === null) {
            // The path ended short, or none was found: it stands a moment, then looks for another way
            this.stoppedAt = now;
            bot.stopAndUpdate();
            if (this.triedFrom && distance(this.triedFrom, bot.getState().getPosition()) > REPATH_DISTANCE)
                this.tries = 0;
            return;
        }
        if (now - this.stoppedAt < GUIDE_RETRY_MS) return;
        if (this.tries >= RETRIES) {
            this.leave(GuideTripReason.GUIDE_BLOCKED);
            return;
        }
        this.tries += 1;
        this.triedFrom = { ...bot.getState().getPosition() };
        this.stoppedAt = null;
        void this.search();
    }

    private async search(to: PositionInterface = this.target.position): Promise<boolean> {
        const bot = this.host.bot;
        this.searching = true;
        this.pathGoal = { ...to };
        // A path still being walked would be kept for a goal this close to it
        bot.cancelPathfinding();
        try {
            return await bot.moveToWithPathfinding(this.pathGoal.x, this.pathGoal.y);
        } catch (error) {
            console.warn('[Guide] Could not look for a way:', error);
            return false;
        } finally {
            this.searching = false;
        }
    }

    private wait(asker: PositionInterface): void {
        this.phase = 'waiting';
        this.waitingSince = Date.now();
        this.widestGap = 0;
        this.stillSince = this.waitingSince;
        this.askedAgainAt = null;
        this.outOfBubbleSince = null;
        this.joinedBubble = false;
        this.holding = null;
        this.atTargetSince = null;
        this.standStill();
        this.host.face(asker);
        this.say(WORDS.waiting());
        this.send(GuideTripState.GUIDE_WAITING);
    }

    private goOn(): void {
        this.phase = 'going';
        this.askedAgainAt = null;
        this.tries = 0;
        this.triedFrom = null;
        this.stoppedAt = null;
        this.send(GuideTripState.GUIDE_GOING);
        void this.search();
    }

    private arrive(asker: PositionInterface): void {
        const bot = this.host.bot;
        this.phase = 'arrived';
        this.arrivalMessageDue = true;
        bot.cancelPathfinding();
        this.send(GuideTripState.GUIDE_ARRIVED);
        this.host.arrived();
        bot.stopAndUpdate();
        this.host.face(asker);
        this.say(WORDS.arrived(this.target.name));
        this.log('arrived');
        this.sendArrivalIfDue();
    }

    /** The chat message about having arrived, once, after any that is still being made. */
    private sendArrivalIfDue(): void {
        if (!this.arrivalMessageDue || this.host.isSendingArrival()) return;
        this.arrivalMessageDue = false;
        this.host.sendArrival(this.target, this.asker.userId);
    }

    private leave(reason: GuideTripReason): void {
        if (reason === GuideTripReason.GUIDE_WAITED) this.say(WORDS.waited());
        if (reason === GuideTripReason.GUIDE_BLOCKED) this.say(WORDS.blocked());
        this.send(GuideTripState.GUIDE_LEFT, reason);
        this.finish(GuideTripReason[reason].replace('GUIDE_', '').toLowerCase(), true);
    }

    private finish(reason: string, goHome: boolean): void {
        if (this.phase === 'over') return;
        // A trip that got there was already counted as ended then
        if (this.phase !== 'arrived') this.log(reason);
        this.phase = 'over';
        this.host.over(goHome);
    }

    private log(reason: string): void {
        if (this.phase !== 'over') console.log(`[Guide] Trip ended: ${reason}`);
    }

    /**
     * The rest of the bubble is asked whether they come too, the ordinary question, once. Not by a visiting Brick or for
     * an accepted offer: those take the asker alone. The trip itself only ever watches the asker.
     */
    private askTheOthers(): void {
        if (this.asker.tripId || this.host.owner()?.visiting) return;
        const others = this.host.othersInBubble(this.asker.userId);
        // An empty list would ask everyone
        if (others.length) this.host.bot.sendFollowRequest(false, others);
    }

    /** The asker's Woka is walked along without a question: they asked. */
    private askToFollow(people: number[]): void {
        this.host.bot.sendFollowRequest(true, people);
    }

    private say(words: { en: string; ar: string }): void {
        this.host.bot.say(this.asker.arabic ? words.ar : words.en);
    }

    private send(state: GuideTripState, reason: GuideTripReason = GuideTripReason.GUIDE_NO_REASON): void {
        this.host.bot.sendGuideTrip({
            person: this.asker.userId,
            tripId: this.tripId,
            state,
            reason,
            place: this.target.name.slice(0, PLACE_MAX),
            x: this.target.position.x,
            y: this.target.position.y,
        });
    }
}
