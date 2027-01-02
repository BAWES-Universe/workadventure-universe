import type { AdminApiService } from "../server/AdminApiService";

/** How often Orbit is told which replies are still being made. It gives a place up after two minutes of silence. */
export const REPLY_PLACE_BEAT_MS = 30_000;
/** The most places Orbit takes in one call. */
const RENEWED_AT_ONCE = 1_000;
/** How many reply ids are remembered, so a message that already asked for its reply is not given up by whoever took it in. */
const REMEMBERED = 2_000;

type Orbit = Pick<AdminApiService, "replyPlaces">;
export type ReplyName = { botId: string; replyId: string };
/** One try's hold on a place. `making`: the turn is still on it. `unconfirmed`: its usage reports on their way to Orbit. */
export type HeldPlace = { name: ReplyName; orbit: Orbit; making: boolean; unconfirmed: number };

/**
 * A reply holds its place in the person's limits while it is being made (Orbit's reply-allowance gives it, under the reply's
 * id). This keeps the places of the replies being made here renewed, and gives back the place of a reply that ended without
 * reporting any usage. A usage report takes the place over by itself, once Orbit has it: until then the place stays renewed.
 */
export class ReplyPlaces {
    private readonly held = new Map<string, HeldPlace>();
    private readonly asked = new Set<string>();
    private timer?: NodeJS.Timeout;

    /** The reply was allowed: it is being made. */
    hold(botId: string, replyId: string, orbit: Orbit): HeldPlace {
        const key = keyOf(botId, replyId);
        this.remember(key);
        const place: HeldPlace = { name: { botId, replyId }, orbit, making: true, unconfirmed: this.held.get(key)?.unconfirmed ?? 0 };
        this.held.set(key, place);
        this.timer ??= setInterval(() => this.beat(), REPLY_PLACE_BEAT_MS);
        this.timer.unref?.();
        return place;
    }

    /** Its usage is on its way to Orbit: the turn no longer gives the place back. */
    reported(botId: string, replyId: string): void {
        const one = this.held.get(keyOf(botId, replyId));
        if (!one) return;
        one.making = false;
        one.unconfirmed += 1;
    }

    /** Orbit has its usage, so the reply counts there now: the place is let go. */
    confirmed(botId: string, replyId: string): void {
        this.held.delete(keyOf(botId, replyId));
        this.rest();
    }

    /** A report could not be delivered. The place is no longer renewed, and Orbit gives it up by itself: it never "ended". */
    lost(botId: string, replyId: string): void {
        const one = this.held.get(keyOf(botId, replyId));
        if (!one) return;
        one.unconfirmed -= 1;
        if (one.unconfirmed <= 0 && !one.making) this.confirmed(botId, replyId);
    }

    /** The turn is over: a place with no usage coming is given back. With `taken`, only while that try's hold is still the one held. */
    giveBack(botId: string, replyId: string, taken?: HeldPlace): void {
        const one = this.held.get(keyOf(botId, replyId));
        if (!one?.making || (taken && one !== taken)) return;
        one.making = false;
        // An earlier try's usage is still on its way: that report takes the place over, or lets it lapse
        if (one.unconfirmed > 0) return;
        this.confirmed(botId, replyId);
        this.tell(one.orbit, { ended: [one.name] });
    }

    /**
     * A voice note was dealt with. When no reply was ever asked for it (it was not heard well, its chat can't be answered),
     * it stops counting as a reply on its way. A reply that was asked for looks after itself.
     */
    noReply(botId: string, replyId: string, orbit: Orbit): void {
        const key = keyOf(botId, replyId);
        // A place still held is looked after however long ago it was asked for
        if (this.asked.has(key) || this.held.has(key)) return;
        this.tell(orbit, { ended: [{ botId, replyId }] });
    }

    private beat(): void {
        const byOrbit = new Map<Orbit, ReplyName[]>();
        for (const { name, orbit } of this.held.values()) byOrbit.set(orbit, [...(byOrbit.get(orbit) ?? []), name]);
        for (const [orbit, names] of byOrbit) {
            for (let from = 0; from < names.length; from += RENEWED_AT_ONCE) this.tell(orbit, { renew: names.slice(from, from + RENEWED_AT_ONCE) });
        }
        this.rest();
    }

    private tell(orbit: Orbit, body: { renew?: ReplyName[]; ended?: ReplyName[] }): void {
        // Best effort: a place nobody renews is given up by itself, so nothing is lost when Orbit can't be told
        void orbit.replyPlaces?.(body)?.catch(() => undefined);
    }

    private rest(): void {
        if (this.held.size > 0 || !this.timer) return;
        clearInterval(this.timer);
        this.timer = undefined;
    }

    private remember(key: string): void {
        this.asked.delete(key);
        this.asked.add(key);
        if (this.asked.size > REMEMBERED) this.asked.delete(this.asked.values().next().value as string);
    }
}

const keyOf = (botId: string, replyId: string): string => JSON.stringify([botId, replyId]);
