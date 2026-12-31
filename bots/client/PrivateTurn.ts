/**
 * A turn said by holding a bot's button (hold to talk), and all that carries on from it, is private to the holder and the
 * bot. Privacy is a property of the turn: it goes with the work the turn starts (through every await, timer and queued
 * line) and is kept with its reply and its cards. It is never worked out from who is there when something is sent, so no
 * timing can make it public. When the holder is no longer there, nothing is sent at all.
 *
 * A typed line whose person was alone with the bot becomes such a turn too, from the moment it arrives (or, for one that
 * arrived with others there, once it is judged to be for them alone when answered), for who is sent it and nothing else: what is logged, remembered and counted is as for any typed line (`heldTurn` tells them apart).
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
    /** Not held: a typed line whose person was alone with the bot when it arrived, or when it was judged. */
    readonly typed?: true;
}

/** `typedFor`: a typed line of this person's is being answered, and may still be judged to be for them alone. */
interface Running {
    turn: PrivateTurn | null;
    typedFor?: number;
    /** See onTurnKept. */
    kept?: (turn: PrivateTurn) => void;
}

const turns = new AsyncLocalStorage<Running>();

/** Runs `work` as part of this private turn, or (null) as nobody's: what is queued from one turn never takes another's. */
export function inTurn<T>(turn: PrivateTurn | null | undefined, work: () => T): T {
    return turns.run({ turn: turn ?? null }, work);
}

/** Runs `work` in `running`, which is emptied once the work is done: what it started that lives on (a timer, a walk) is not part of it. */
function runThenClear<T>(running: Running, work: () => Promise<T>): Promise<T> {
    return turns.run(running, () =>
        work().finally(() => {
            running.turn = null;
            running.typedFor = undefined;
            running.kept = undefined;
        })
    );
}

/**
 * Runs the handling of a typed line that has just arrived. `turn`: its private turn when its person was alone with the bot
 * at that moment, so it stays theirs however long it waits to be answered, and also when they leave meanwhile; else null.
 */
export function inArrivedTurn<T>(turn: PrivateTurn | null, work: () => Promise<T>): Promise<T> {
    return runThenClear({ turn }, work);
}

/**
 * Runs the answering of a typed line, which is private already when it arrived so, and otherwise may be made private by
 * `keepTurnToOne`. Its reply and its cards keep their own record of who they are for.
 */
export function inTypedTurn<T>(playerId: number, work: () => Promise<T>): Promise<T> {
    const arrived = privateTurn();
    return runThenClear({ turn: arrived?.typed && arrived.playerId === playerId ? arrived : null, typedFor: playerId }, work);
}

/** The typed line being answered was judged to be for its person alone: the rest of its turn is private to them. */
export function keepTurnToOne(turn: PrivateTurn): void {
    const running = turns.getStore();
    if (!running || running.typedFor !== turn.playerId || running.turn) return;
    running.turn = turn;
    running.kept?.(turn);
}

/** Has `listener` told when the typed line being answered is judged to be for its person alone (see keepTurnToOne). */
export function onTurnKept(listener: (turn: PrivateTurn) => void): void {
    const running = turns.getStore();
    if (running) running.kept = listener;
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
