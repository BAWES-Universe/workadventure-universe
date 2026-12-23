/**
 * A turn said by holding a bot's button (hold to talk), and all that carries on from it, is private to the holder and the
 * bot. Privacy is a property of the turn: it goes with the work the turn starts (through every await, timer and queued
 * line) and is kept with its reply and its cards. It is never worked out from who is there when something is sent, so no
 * timing can make it public. When the holder is no longer there, nothing is sent at all.
 *
 * A typed line answered while its person was alone with the bot becomes such a turn too, once that is judged, for who is
 * sent it and nothing else: what is logged, remembered and counted is as for any typed line (`heldTurn` tells them apart).
 *
 * `BotClient` is where it is enforced: every way the bot puts something into a space asks `privateTurn` first.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface PrivateTurn {
    /** The holder: the one person anything from this turn may reach. */
    readonly playerId: number;
    /** The space it was said in. Left out for what reaches them later wherever they are (the end of a walk they asked for). */
    readonly spaceName?: string;
    /** Who the holder was when it started (their uuid): someone else given their number since is not them. */
    readonly who?: string;
    /** Not held: a typed line answered while its person was alone with the bot. */
    readonly typed?: true;
}

/** `typedFor`: a typed line of this person's is being answered, and may still be judged to be for them alone. */
const turns = new AsyncLocalStorage<{ turn: PrivateTurn | null; typedFor?: number }>();

/** Runs `work` as part of this private turn, or (null) as nobody's: what is queued from one turn never takes another's. */
export function inTurn<T>(turn: PrivateTurn | null | undefined, work: () => T): T {
    return turns.run({ turn: turn ?? null }, work);
}

/**
 * Runs the answering of a typed line, which `keepTurnToOne` may make private. Once it is answered, what it started that
 * lives on (a timer, a walk) is no longer part of it: its reply and its cards keep their own record of who they are for.
 */
export function inTypedTurn<T>(playerId: number, work: () => Promise<T>): Promise<T> {
    const running: { turn: PrivateTurn | null; typedFor?: number } = { turn: null, typedFor: playerId };
    return turns.run(running, () =>
        work().finally(() => {
            running.turn = null;
            running.typedFor = undefined;
        })
    );
}

/** The typed line being answered was judged to be for its person alone: the rest of its turn is private to them. */
export function keepTurnToOne(turn: PrivateTurn): void {
    const running = turns.getStore();
    if (running && running.typedFor === turn.playerId) running.turn ??= turn;
}

/** The private turn the running work belongs to, if any: whatever it sends is for its person alone. */
export function privateTurn(): PrivateTurn | undefined {
    return turns.getStore()?.turn ?? undefined;
}

/** The held turn the running work belongs to, if any. */
export function heldTurn(): PrivateTurn | undefined {
    const turn = privateTurn();
    return turn?.typed ? undefined : turn;
}
