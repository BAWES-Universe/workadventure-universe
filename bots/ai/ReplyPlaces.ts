import type { AdminApiService } from "../server/AdminApiService";

/** How often Orbit is told which replies are still being made. It gives a place up after two minutes of silence. */
export const REPLY_PLACE_BEAT_MS = 30_000;
/** How many reply ids are remembered, so a message that already asked for its reply is not given up by whoever took it in. */
const REMEMBERED = 2_000;

type Orbit = Pick<AdminApiService, "replyPlaces">;
export type ReplyName = { botId: string; replyId: string };

/**
 * A reply holds its place in the person's limits while it is being made (Orbit's reply-allowance gives it, under the reply's
 * id). This keeps the places of the replies being made here renewed, and gives back the place of a reply that ended without
 * reporting any usage. A usage report takes the place over by itself.
 */
export class ReplyPlaces {
    private readonly held = new Map<string, { name: ReplyName; orbit: Orbit }>();
    private readonly asked = new Set<string>();
    private timer?: NodeJS.Timeout;

    /** The reply was allowed: it is being made. */
    hold(botId: string, replyId: string, orbit: Orbit): void {
        const key = keyOf(botId, replyId);
        this.remember(key);
        this.held.set(key, { name: { botId, replyId }, orbit });
        this.timer ??= setInterval(() => this.beat(), REPLY_PLACE_BEAT_MS);
        this.timer.unref?.();
    }

    /** Its usage is on its way to Orbit. */
    reported(botId: string, replyId: string): void {
        this.held.delete(keyOf(botId, replyId));
        this.rest();
    }

    /** The turn is over: a place still held has no usage coming, so it is given back. */
    giveBack(botId: string, replyId: string): void {
        const one = this.held.get(keyOf(botId, replyId));
        if (!one) return;
        this.reported(botId, replyId);
        this.tell(one.orbit, { ended: [one.name] });
    }

    /**
     * A voice note was dealt with. When no reply was ever asked for it (it was not heard well, its chat can't be answered),
     * it stops counting as a reply on its way. A reply that was asked for looks after itself.
     */
    noReply(botId: string, replyId: string, orbit: Orbit): void {
        if (this.asked.has(keyOf(botId, replyId))) return;
        this.tell(orbit, { ended: [{ botId, replyId }] });
    }

    private beat(): void {
        const byOrbit = new Map<Orbit, ReplyName[]>();
        for (const { name, orbit } of this.held.values()) byOrbit.set(orbit, [...(byOrbit.get(orbit) ?? []), name]);
        for (const [orbit, renew] of byOrbit) this.tell(orbit, { renew });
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
