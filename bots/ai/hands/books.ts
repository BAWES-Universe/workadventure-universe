/**
 * Where each model call of a Brick's own work is counted: in the computer allowance of the person it works for, or as chat. One
 * place, never both, and by what the call did, never by the words: from a job's first computer step to its end the calls that run,
 * read or report that work are the computer's; a new message answered without using the computer is chat; a mixed call is the
 * computer's. Each call is booked as it ends, so a restart loses none that finished.
 */
import type { HandsAsk, HandsUse } from './use';

/** The computer job the work runs under, and the ownership this server holds it by. */
export interface HandsJobRef {
    jobId: string;
    epoch: number;
}

export interface HandsBooksAi {
    /** Room for one call from the person's computer allowance. `reason` `refused`: the job is not one this call can be counted on. */
    authorizeHandsCall(job: HandsJobRef, callId: string, use: HandsUse, estimateMicros: number): Promise<{ ok: true } | { ok: false; reason: string }>;
    /** What a call the computer had room for came to. */
    settleHandsCall(ask: HandsAsk, job: HandsJobRef, callId: string, use: HandsUse): Promise<void>;
    /** A call with room that never went out. */
    releaseHandsCall(job: HandsJobRef, callId: string): Promise<void>;
    /** A call that is chat: a usage row that is no reply of its own (the message it answers is counted once, by itself). */
    recordHandsChat(ask: HandsAsk, use: HandsUse): Promise<void>;
    /** How the person's own key did. */
    recordHandsHealth(ask: HandsAsk, use: HandsUse): Promise<void>;
}

/** Orbit has no room for this call: the work pauses with its place kept. */
export class ComputerCallsRefused extends Error {
    constructor(readonly reason: string) {
        super('there is no room for this call');
    }
}

/** Orbit's words for the person's own limit, which pauses the job; `pool` is our capacity; anything else means the job cannot take the call. */
const THEIR_LIMIT = new Set(['allowance', 'rule']);

export class HandsBooks {
    private line: Promise<void> = Promise.resolve();
    /** Calls that used the computer before its job was there. */
    private held: { callId: string; use: HandsUse }[] = [];
    private last?: HandsUse;

    constructor(
        private readonly ai: HandsBooksAi,
        private readonly ask: HandsAsk,
        private readonly job: () => HandsJobRef | undefined,
    ) {}

    /**
     * Before a call that is the computer's by where the work stands: the room is taken first. Resolves the job it was taken on,
     * `chat` when the job cannot take it (paused by its person), or undefined when the call is placed after it ran. Throws when
     * there is no room.
     */
    async before(callId: string, use: HandsUse, estimateMicros: number, newMessage: boolean): Promise<HandsJobRef | 'chat' | undefined> {
        const job = this.job();
        if (!job || newMessage) return undefined;
        await this.line;
        const room = await this.ai.authorizeHandsCall(job, callId, use, estimateMicros).catch(() => undefined);
        if (!room) return undefined;
        if (room.ok) return job;
        if (THEIR_LIMIT.has(room.reason)) throw new ComputerCallsRefused(room.reason);
        // Our capacity, not their limit: tried again as a model that is down is, and said so if it stays
        if (room.reason === 'pool') throw new Error('503: there is no room for the call just now');
        return 'chat';
    }

    /** A call is over, however it ended. */
    after(call: { callId: string; use: HandsUse; room?: HandsJobRef | 'chat'; usedComputer: boolean; newMessage: boolean }): void {
        const { callId, use, room, usedComputer, newMessage } = call;
        const roomOn = room === 'chat' ? undefined : room;
        const job = this.job();
        this.queue(async () => {
            await this.flush(job);
            // Nothing went to a provider
            if (!use.route) {
                if (roomOn) await this.ai.releaseHandsCall(roomOn, callId);
                return;
            }
            this.last = use;
            if (roomOn) await this.ai.settleHandsCall(this.ask, roomOn, callId, use);
            else if (room === 'chat' || (!usedComputer && (newMessage || !job))) await this.ai.recordHandsChat(this.ask, use);
            else if (job) await this.count(job, callId, use);
            else this.held.push({ callId, use });
        });
    }

    /** The answer is over: what still waits for a job was chat after all, and the key's state is told. */
    finish(): void {
        const job = this.job();
        const last = this.last;
        this.last = undefined;
        this.queue(async () => {
            await this.flush(job);
            for (const { use } of this.held.splice(0)) await this.ai.recordHandsChat(this.ask, use);
            if (last) await this.ai.recordHandsHealth(this.ask, last);
        });
    }

    /** Everything booked so far is written. */
    settled(): Promise<void> {
        return this.line;
    }

    private async flush(job: HandsJobRef | undefined): Promise<void> {
        if (!job) return;
        for (const { callId, use } of this.held.splice(0)) await this.count(job, callId, use);
    }

    /** A call placed after it ran. */
    private async count(job: HandsJobRef, callId: string, use: HandsUse): Promise<void> {
        const ask = () => this.ai.authorizeHandsCall(job, callId, use, use.costMicros());
        // It has already run, so it must reach the books: asked again (under the same id, so it is one call) when Orbit was away
        const room = await ask().catch(() => new Promise((resolve) => setTimeout(resolve, 2_000)).then(ask));
        if (room.ok) await this.ai.settleHandsCall(this.ask, job, callId, use);
        else await this.ai.recordHandsChat(this.ask, use);
    }

    private queue(write: () => Promise<void>): void {
        this.line = this.line.then(write).catch((error) => {
            console.warn('[BrickHands] a call could not be counted:', error instanceof Error ? error.message : 'unknown');
        });
    }
}
