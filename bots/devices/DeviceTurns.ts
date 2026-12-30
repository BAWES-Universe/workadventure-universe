/**
 * A turn spoken on a linked device (device link contract v2.2, parts 6, 8, 9, 10, 13), from the ticket the gateway hands over to
 * the answer the board shows and plays:
 *
 * 1. Orbit says whose turn the ticket is (one use). The sound must be the bytes that ticket was made for.
 * 2. It is heard as a voice note to the Brick: the same turn at Orbit, reserved and counted once, however often it is sent.
 * 3. The words get an answer that is talk only (`AIService.talkOnly`): no tool, so nothing can be run, changed or bought by what
 *    was said, and nothing is read from or added to the Brick's memory. The words and the Brick's answer go to the owner's own
 *    chat with the Brick.
 * 4. The board gets the first sentences, as a caption and as sound.
 *
 * A stop, a disconnect or the deadline ends the work, not only what reaches the board: it is asked about before every step that
 * costs something or leaves something behind. What was already bought stays counted.
 *
 * Nobody else sees a turn: nothing is written to the Brick's conversation log and nothing is said in any room but the owner's own.
 * The sound is never kept: it is held in memory only while the turn runs or its answer waits. The words are kept only as the
 * owner's chat keeps them, where the owner can delete them, and words that hold a key are not written there. Neither is logged.
 */
import { createHash } from 'node:crypto';
import type { TalkAnswer } from '../ai/AIService';
import { parseEmotionsFromResponse } from '../ai/EmotionParser';
import { SPOKEN_TURN } from '../ai/brickRules';
import { instructionsFor, type DmReply } from '../server/DmReplyService';
import type { BotConfiguration } from '../server/AdminApiService';
import { hideSecrets } from '../server/hideSecretsInChat';
import type { SpokenNotes, SpokenTurn } from '../voice/NoteTurns';
import { detectLanguage } from '../matrix/BotStatusNotes';
import { noLongerThan } from '../server/noLongerThan';
import { holdsAKey, keyInChatReply } from '../matrix/KeyInChat';
import { spokenFrom } from './spokenText';
import type { SpeakInput } from './SpokenVoice';
import type { RedeemedTurn } from './types';

export type { RedeemedTurn };

/** The bot's side of the person's own chat (MatrixDmBridge). */
export interface SpokenChat {
    mayTalk(botId: string, matrixUserId: string): Promise<boolean | null>;
    roomToSpeakIn(botId: string, matrixUserId: string): Promise<{ ok: true; roomId: string } | { ok: false; reason: string }>;
    deliverSpokenReply(botId: string, roomId: string, ownerId: string, config: BotConfiguration, reply: Pick<DmReply, 'text' | 'replyLimit'>, stillOn?: () => Promise<boolean>): Promise<void>;
    deliverSpokenWords(botId: string, roomId: string, ownerId: string, turnId: string, words: string, stillOn?: () => Promise<boolean>): Promise<void>;
}

export interface DeviceTurnsPorts {
    /** Null when the ticket is no good. Throws when Orbit can't be asked. */
    redeem(ticket: string): Promise<RedeemedTurn | null>;
    /** Whether the link and the Brick are still as the turn began. Null when Orbit can't be asked. */
    live(turnId: string): Promise<boolean | null>;
    botConfig(botId: string): Promise<BotConfiguration | null>;
    notes: SpokenNotes;
    /** What the answer would run on for this person, so the reply is counted against whoever pays. Null when it can't be told. */
    replySource(providerId: string, botId: string, userId: string): Promise<'universe-ai' | 'provider' | 'own-key' | null>;
    talk(input: { botId: string; providerId: string; instructions: string; words: string; userId: string; signal: AbortSignal; stillOn: () => Promise<boolean> }): Promise<TalkAnswer>;
    chat?: SpokenChat;
    speak(input: SpeakInput): Promise<Buffer | null>;
    now?: () => number;
    log?(message: string): void;
}

export type TurnReason = 'too-long' | 'limit' | 'busy' | 'no-hearing' | 'no-brick' | 'unknown' | 'failed';

export interface SpokenAnswer {
    caption: string;
    more: boolean;
}

/** What the gateway reads of a turn. `rev` goes up with every change. */
export interface TurnView {
    rev: number;
    state: 'hearing' | 'heard' | 'thinking' | 'working' | 'done' | 'failed';
    reason?: TurnReason;
    resetsAt?: string;
    answer?: SpokenAnswer;
    sound?: { bytes: number; sha256: string };
}

interface Turn {
    turnId: string;
    contentHash: string;
    tickets: Set<string>;
    view: TurnView;
    sound?: Buffer;
    noteTurnId?: string;
    /** Aborted by a stop or the deadline: nothing more is done for this turn. */
    stop: AbortController;
    running: boolean;
    waiting: Set<() => void>;
    changedAt: number;
}

export interface DeviceTurnsLimits {
    /** Turns being read or worked on at once; one more is busy, before a byte of it is read. */
    atOnce: number;
    /** Turns held, their answers waiting included. Over it the oldest finished one is let go. */
    held: number;
    /** All the answers' sound held at once. Over it the oldest is let go: that turn keeps its caption. */
    soundBytes: number;
    /** The longest a turn is worked on. */
    deadlineMs: number;
    /** The waits before asking again whether a turn is still on, when Orbit can't be asked. */
    askAgainMs: number[];
}

export const DEFAULT_LIMITS: DeviceTurnsLimits = { atOnce: 32, held: 200, soundBytes: 32 * 1024 * 1024, deadlineMs: 3 * 60_000, askAgainMs: [500, 1500] };

/** A turn's answer waits this long for a board that dropped, as long as Orbit keeps a note's answer. */
const KEPT_MS = 15 * 60_000;
const SWEEP_MS = 60_000;
/** A recording's bytes for each second of it: 64 kbit/s, far above what the board records at, and the file's own headers. */
export const maxBytesFor = (seconds: number): number => seconds * 8000 + 16 * 1024;

/** Said to the model with every turn spoken on a device. */
const TALK_ONLY =
    '\n\nHere you can only talk. You cannot use Apps or your computer, look anything up, make, send, change or set anything, and you cannot see what you know or remember about them or any earlier message. When what they ask needs one of those, say in one short sentence that they can ask you for it in chat.';

const digestOf = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const finished = (turn: Turn): boolean => turn.view.state === 'done' || turn.view.state === 'failed';

export type Submitted = { ok: true } | { ok: false; status: number; reason: TurnReason };

export class DeviceTurns {
    private readonly turns = new Map<string, Turn>();
    /** Which turn each ticket seen opens. A ticket is kept only as its digest. */
    private readonly byTicket = new Map<string, Turn>();
    /** Recordings being read now. */
    private reading = 0;
    /** The runs under way, so a shutdown can wait for them. */
    private readonly working = new Set<Promise<void>>();
    private closing = false;
    private readonly sweeper: NodeJS.Timeout;

    constructor(
        private readonly ports: DeviceTurnsPorts,
        private readonly limits: DeviceTurnsLimits = DEFAULT_LIMITS
    ) {
        // Answers are let go when their time is over, whether or not another turn ever comes
        this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
        this.sweeper.unref?.();
    }

    close(): void {
        clearInterval(this.sweeper);
        for (const [id, turn] of this.turns) {
            turn.stop.abort();
            this.drop(id, turn);
        }
    }

    /**
     * The server is going: no new turn is taken, and the ones under way have until `graceMs` to finish. What is still running
     * then is stopped, and has `settleMs` of that time to count what it bought. False when something was still not done.
     */
    async shutDown(graceMs: number, settleMs = 2000): Promise<boolean> {
        this.closing = true;
        const settled = async (ms: number) =>
            (await noLongerThan(Math.max(ms, 0), 'spoken turns', Promise.allSettled([...this.working]))) !== undefined;
        if (await settled(graceMs - settleMs)) return true;
        for (const turn of this.turns.values()) {
            if (!turn.running) continue;
            this.fail(turn, 'failed');
            turn.stop.abort();
        }
        return settled(settleMs);
    }

    private now(): number {
        return (this.ports.now ?? Date.now)();
    }

    private log(message: string): void {
        this.ports.log?.(message);
    }

    /** The turn this ticket opens, or undefined. */
    find(ticket: string): Turn | undefined {
        return this.byTicket.get(digestOf(ticket));
    }

    sweep(): void {
        const now = this.now();
        for (const [id, turn] of this.turns) {
            if (finished(turn) && !turn.running && now - turn.changedAt > KEPT_MS) this.drop(id, turn);
        }
    }

    private drop(id: string, turn: Turn): void {
        this.turns.delete(id);
        for (const ticket of turn.tickets) this.byTicket.delete(ticket);
    }

    private busy(): boolean {
        let running = this.reading;
        for (const turn of this.turns.values()) if (turn.running) running++;
        return running >= this.limits.atOnce;
    }

    /** Lets the oldest finished turn go when the store is full. False when every one held is still being worked on. */
    private roomForOne(): boolean {
        if (this.turns.size < this.limits.held) return true;
        for (const [id, turn] of this.turns) {
            if (!finished(turn) || turn.running) continue;
            this.drop(id, turn);
            return true;
        }
        return false;
    }

    /**
     * Takes a turn: the ticket is used at Orbit first, so nobody without one gets a byte read, and there has to be room for
     * the turn before its sound is read. `read` gives the sound, at most `maxBytes` of it, or null when there is more.
     */
    async submit(ticket: string, read: (maxBytes: number) => Promise<Uint8Array | null>): Promise<Submitted> {
        if (this.closing) return { ok: false, status: 429, reason: 'busy' };
        this.sweep();
        let redeemed: RedeemedTurn | null;
        try {
            redeemed = await this.ports.redeem(ticket);
        } catch {
            return { ok: false, status: 503, reason: 'failed' };
        }
        if (!redeemed) return { ok: false, status: 404, reason: 'unknown' };
        if (this.busy()) return { ok: false, status: 429, reason: 'busy' };
        this.reading++;
        let bytes: Uint8Array | null;
        try {
            bytes = await read(maxBytesFor(redeemed.seconds));
        } finally {
            this.reading--;
        }
        if (!bytes) return { ok: false, status: 413, reason: 'too-long' };
        if (digestOf(bytes) !== redeemed.contentHash) return { ok: false, status: 400, reason: 'failed' };
        // Began while the sound was being read
        if (this.closing) return { ok: false, status: 429, reason: 'busy' };

        let turn = this.turns.get(redeemed.turnId);
        // A turn that ended in a passing trouble may be sent again; Orbit still counts it once
        if (turn && turn.view.state === 'failed' && (turn.view.reason === 'busy' || turn.view.reason === 'failed')) {
            turn.stop.abort();
            this.drop(redeemed.turnId, turn);
            turn = undefined;
        }
        const digest = digestOf(ticket);
        if (turn) {
            if (turn.contentHash !== redeemed.contentHash) return { ok: false, status: 409, reason: 'failed' };
            turn.tickets.add(digest);
            this.byTicket.set(digest, turn);
            return { ok: true };
        }
        if (!this.roomForOne()) return { ok: false, status: 429, reason: 'busy' };
        turn = {
            turnId: redeemed.turnId,
            contentHash: redeemed.contentHash,
            tickets: new Set([digest]),
            view: { rev: 1, state: 'hearing' },
            stop: new AbortController(),
            running: true,
            waiting: new Set(),
            changedAt: this.now(),
        };
        this.turns.set(redeemed.turnId, turn);
        this.byTicket.set(digest, turn);
        const taken = turn;
        const held = redeemed;
        let deadline: NodeJS.Timeout | undefined;
        // Over the deadline the turn is over and its place is free, whether or not something it asked for ever answers
        const overdue = new Promise<void>((resolve) => {
            deadline = setTimeout(() => {
                this.fail(taken, 'failed');
                taken.stop.abort();
                resolve();
            }, this.limits.deadlineMs);
            deadline.unref?.();
        });
        const work = this.run(taken, held, bytes);
        this.working.add(work);
        const forget = () => void this.working.delete(work);
        void work.then(forget, forget);
        void Promise.race([work, overdue])
            .catch((error) => {
                this.log(`a spoken turn failed (${error instanceof Error ? error.name : 'unknown'})`);
                this.fail(taken, 'failed');
            })
            .finally(() => {
                clearTimeout(deadline);
                taken.running = false;
            });
        return { ok: true };
    }

    /** The turn's view once it is newer than `after`, or after `waitMs`. */
    async wait(turn: Turn, after: number, waitMs: number): Promise<TurnView> {
        if (turn.view.rev <= after && !finished(turn)) {
            await new Promise<void>((resolve) => {
                const done = () => {
                    clearTimeout(timer);
                    turn.waiting.delete(done);
                    resolve();
                };
                const timer = setTimeout(done, waitMs);
                turn.waiting.add(done);
            });
        }
        return turn.view;
    }

    /** Nothing more is done for this turn. A turn already answered only lets its sound go. */
    stop(turn: Turn): void {
        turn.stop.abort();
        this.release(turn);
        this.fail(turn, 'unknown');
    }

    /** The board showed and played the answer: Orbit lets go of what it kept, and so does this server. */
    async delivered(turn: Turn): Promise<void> {
        this.release(turn);
        if (turn.noteTurnId) await this.ports.notes.delivered(turn.noteTurnId);
    }

    /** Lets a turn's sound go, and stops saying there is one. The caption stays. */
    private release(turn: Turn): void {
        turn.sound = undefined;
        if (!turn.view.sound) return;
        const { sound: _gone, ...view } = turn.view;
        turn.view = { ...view, rev: view.rev + 1 };
        for (const waiter of [...turn.waiting]) waiter();
    }

    private set(turn: Turn, change: Partial<Omit<TurnView, 'rev'>>): void {
        // Over is over: a late step of stopped work changes nothing
        if (finished(turn)) return;
        turn.view = { ...turn.view, ...change, rev: turn.view.rev + 1 };
        turn.changedAt = this.now();
        for (const waiter of [...turn.waiting]) waiter();
    }

    private fail(turn: Turn, reason: TurnReason, resetsAt?: string): void {
        this.set(turn, { state: 'failed', reason, ...(resetsAt ? { resetsAt } : {}) });
    }

    /**
     * Asked before every step that costs something or leaves something behind. False ends the turn. A clear no ends it at
     * once; no answer is asked again, so that one missed ask does not throw away an answer that was paid for.
     */
    private async goOn(turn: Turn): Promise<boolean> {
        let live: boolean | null = null;
        for (let attempt = 0; ; attempt++) {
            if (turn.stop.signal.aborted) return false;
            live = await this.ports.live(turn.turnId);
            const wait = this.limits.askAgainMs[attempt];
            if (live !== null || wait === undefined) break;
            await new Promise<void>((resolve) => setTimeout(resolve, wait).unref?.());
        }
        if (turn.stop.signal.aborted) return false;
        if (live) return true;
        // Disconnected, or the Brick is not theirs on that seat any more: over. Orbit still not answering: failed (sent again it
        // runs when nothing was reserved yet; after that the person speaks again, which is a new turn)
        this.fail(turn, live === false ? 'unknown' : 'failed');
        turn.stop.abort();
        return false;
    }

    private async run(turn: Turn, held: RedeemedTurn, bytes: Uint8Array): Promise<void> {
        const { botId } = held;
        /** Handed to every step that waits before it pays for something or says something, to be asked right before it does. */
        const stillOn = () => this.goOn(turn);
        const config = await this.ports.botConfig(botId);
        if (!config || config.brick?.deleted || config.enabled === false) return this.fail(turn, 'no-brick');
        const providerId = config.aiProviderRef;
        if (!providerId) return this.fail(turn, 'failed');
        const chatId = held.person.matrixUserId;
        const chat = chatId ? this.ports.chat : undefined;
        if (chat && chatId) {
            const may = await chat.mayTalk(botId, chatId);
            if (may === false) return this.fail(turn, 'no-brick');
            if (may === null) return this.fail(turn, 'failed');
        }
        /** The person's own chat with the Brick, asked each time: making an answer takes a while, and someone may have joined it. */
        const inOwnChat = async (what: string, send: (chat: SpokenChat, roomId: string, ownerId: string) => Promise<void>): Promise<void> => {
            try {
                if (!chat || !chatId || !(await this.goOn(turn))) return;
                const room = await chat.roomToSpeakIn(botId, chatId);
                if (!room.ok || turn.stop.signal.aborted) return;
                await send(chat, room.roomId, chatId);
            } catch (error) {
                this.log(`could not put ${what} in the chat (${error instanceof Error ? error.name : 'unknown'})`);
            }
        };
        const post = (reply: Pick<DmReply, 'text' | 'replyLimit'>): Promise<void> =>
            inOwnChat('a spoken answer', (chat, roomId, ownerId) => chat.deliverSpokenReply(botId, roomId, ownerId, config, reply, stillOn));

        const source = await this.ports.replySource(providerId, botId, held.person.uuid);
        // Who would pay can't be told: nothing is reserved or heard, and it may be sent again
        if (!source) return this.fail(turn, 'failed');
        if (!(await this.goOn(turn))) return;
        const heard: SpokenTurn = await this.ports.notes.spokenNote({
            botId,
            userId: held.person.uuid,
            turnId: held.turnId,
            deviceId: held.deviceId,
            bytes,
            contentHash: held.contentHash,
            source,
            stillOn,
        });

        if (heard.kind === 'refused') {
            // Used up: the usual limit card is in their chat, as for a typed message
            if (heard.replyLimit) await post({ text: '', replyLimit: heard.replyLimit as DmReply['replyLimit'] });
            return this.fail(turn, heard.why, heard.resetsAt);
        }
        if (heard.kind === 'expired') return this.fail(turn, 'unknown');
        if (heard.kind === 'uncertain') return this.fail(turn, 'failed');
        if (heard.kind === 'answered') {
            turn.noteTurnId = heard.turnId;
            // Answered before (this server restarted): the kept answer again, without asking the model or posting anything twice
            // Nothing kept: it was stopped then, and it stays stopped
            return heard.answer ? this.answer(turn, held, heard.answer) : this.fail(turn, 'unknown');
        }

        turn.noteTurnId = heard.turnId;
        const words = heard.transcript;
        const giveUp = () => this.ports.notes.answerFailed(heard.turnId, heard.generation);
        if (!words.trim() || !(await this.goOn(turn))) {
            await giveUp();
            return this.fail(turn, 'failed');
        }
        this.set(turn, { state: 'heard' });

        let answer: TalkAnswer;
        // Sent while the answer is made, so it costs no time, and waited for before the answer so that the chat has them in order
        let wordsSent: Promise<void> = Promise.resolve();
        // A key said aloud is treated like one typed: never written in the chat, never given to the model
        if (holdsAKey(words)) {
            answer = { text: keyInChatReply(detectLanguage(words)) };
        } else {
            wordsSent = inOwnChat('the spoken words', (chat, roomId, ownerId) => chat.deliverSpokenWords(botId, roomId, ownerId, heard.turnId, words, stillOn));
            this.set(turn, { state: 'thinking' });
            answer = await this.ports
                .talk({
                    botId,
                    providerId,
                    instructions: `${instructionsFor(config)}${SPOKEN_TURN}${TALK_ONLY}`,
                    words,
                    userId: held.person.uuid,
                    signal: turn.stop.signal,
                    stillOn,
                })
                // The talk call throws only before the model is asked: nothing is bought, so the stage is given back below
                .catch((error: unknown): TalkAnswer => {
                    this.log(`could not ask for a spoken answer (${error instanceof Error ? error.name : 'unknown'})`);
                    return { failed: true, unasked: true };
                });
        }
        await wordsSent;

        if ('replyLimit' in answer) {
            await giveUp();
            await post({ text: '', replyLimit: answer.replyLimit });
            return this.fail(turn, 'limit', answer.replyLimit.resetsAt);
        }
        const text = 'text' in answer ? hideSecrets(parseEmotionsFromResponse(answer.text).cleanedResponse).trim() : '';
        if (!text) {
            // Stopped after the model was asked: that reply is bought, so it is never asked for again
            if (turn.stop.signal.aborted && !('unasked' in answer && answer.unasked)) await this.ports.notes.answered(heard.turnId, heard.generation, '').catch(() => undefined);
            else await giveUp();
            return this.fail(turn, 'failed');
        }
        await post({ text });
        // Stopped by now: the answer's words are not kept either
        await this.ports.notes.answered(heard.turnId, heard.generation, turn.stop.signal.aborted ? '' : text).catch(() => this.log('could not keep a spoken answer at Orbit'));
        await this.answer(turn, held, text);
    }

    private async answer(turn: Turn, held: RedeemedTurn, text: string): Promise<void> {
        if (!(await this.goOn(turn))) return;
        const spoken = spokenFrom(text);
        const sound = spoken.said
            ? await this.ports.speak({ botId: held.botId, userId: held.person.uuid, turnId: held.turnId, text: spoken.said, defaultVoice: held.defaultVoice, signal: turn.stop.signal, stillOn: () => this.goOn(turn) })
            : null;
        if (turn.stop.signal.aborted) return;
        if (sound) this.keepSound(turn, sound);
        this.set(turn, {
            state: 'done',
            answer: { caption: spoken.caption, more: spoken.more },
            ...(turn.sound ? { sound: { bytes: turn.sound.byteLength, sha256: digestOf(turn.sound) } } : {}),
        });
    }

    private keepSound(turn: Turn, sound: Buffer): void {
        let total = sound.byteLength;
        for (const other of this.turns.values()) total += other === turn ? 0 : (other.sound?.byteLength ?? 0);
        for (const other of this.turns.values()) {
            if (total <= this.limits.soundBytes) break;
            if (other === turn || !other.sound) continue;
            total -= other.sound.byteLength;
            this.release(other);
        }
        if (total <= this.limits.soundBytes) turn.sound = sound;
    }
}
