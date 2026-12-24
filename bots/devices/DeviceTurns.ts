/**
 * A turn spoken on a linked device (device link contract v2.2, parts 6, 8, 9, 10, 13), from the ticket the gateway hands over to
 * the answer the board shows and plays:
 *
 * 1. Orbit says whose turn the ticket is (one use). The sound must be the bytes that ticket was made for.
 * 2. It is heard as a voice note to the Brick: the same turn at Orbit, reserved and counted once, however often it is sent.
 * 3. The words go the way a typed direct message goes (memory, Apps, limits, approvals), with the owner as the person. What the
 *    answer brings beyond words goes to the owner's own chat with the Brick.
 * 4. The board gets the first sentences, as a caption and as sound.
 *
 * Nobody else sees a turn: nothing is written to the Brick's conversation log and nothing is said in any room. The words and the
 * sound are held in memory only while the turn runs or its answer waits, and are never logged.
 */
import { createHash } from 'node:crypto';
import type { DmPerson, DmReply, DmReplyHooks } from '../server/DmReplyService';
import type { BotConfiguration } from '../server/AdminApiService';
import type { SpokenNotes, SpokenTurn } from '../voice/NoteTurns';
import type { Asker } from '../mcp/ToolApprovals';
import { detectLanguage } from '../matrix/BotStatusNotes';
import { holdsAKey, keyInChatReply } from '../matrix/KeyInChat';
import { spokenFrom } from './spokenText';
import type { DefaultVoice, SpeakInput } from './SpokenVoice';

/** What Orbit says of a ticket (POST /api/devices/turns/redeem). */
export interface RedeemedTurn {
    person: { uuid: string; name: string; matrixUserId: string | null };
    botId: string;
    deviceId: string;
    turnId: string;
    contentHash: string;
    seconds: number;
    defaultVoice: DefaultVoice | null;
}

/** The bot's side of the person's own chat (MatrixDmBridge). */
export interface SpokenChat {
    mayTalk(botId: string, matrixUserId: string): Promise<boolean | null>;
    roomToSpeakIn(botId: string, matrixUserId: string): Promise<{ ok: true; roomId: string } | { ok: false; reason: string }>;
    spokenProgress(botId: string, roomId: string, person: DmPerson, working: () => void): Required<Pick<DmReplyHooks, 'onInterimMessage' | 'onSteps'>>;
    deliverSpokenReply(botId: string, roomId: string, person: DmPerson, config: BotConfiguration, reply: DmReply): Promise<void>;
}

export interface SpokenApprovals {
    newRequest(botId: string, roomId: string, person: Asker): void;
    onPersonMessage(botId: string, roomId: string, person: Asker): Promise<void>;
    shownSince(botId: string, roomId: string, person: Asker, at: number): boolean;
}

export interface DeviceTurnsPorts {
    /** Null when the ticket is no good. Throws when Orbit can't be asked. */
    redeem(ticket: string): Promise<RedeemedTurn | null>;
    botConfig(botId: string): Promise<BotConfiguration | null>;
    notes: SpokenNotes;
    reply(botId: string, person: DmPerson, text: string, hooks: DmReplyHooks): Promise<DmReply | null>;
    chat?: SpokenChat;
    approvals?: SpokenApprovals;
    speak(input: SpeakInput): Promise<Buffer | null>;
    now?: () => number;
    log?(message: string): void;
}

export type TurnReason = 'too-long' | 'limit' | 'busy' | 'no-hearing' | 'no-brick' | 'unknown' | 'failed';

export interface SpokenAnswer {
    caption: string;
    more: boolean;
    /** The kind of thing the answer put in the chat, never its title. */
    made?: 'page' | 'picture' | 'file' | 'brick';
    /** Something waits for the person's OK in their chat. */
    needsOk?: boolean;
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
    /** The person touched the screen or held again: the work may finish, nothing is made for the board any more. */
    stopped: boolean;
    waiting: Set<() => void>;
    changedAt: number;
}

/** A turn's answer waits this long for a board that dropped, as long as Orbit keeps a note's answer. */
const KEPT_MS = 15 * 60_000;
/** Turns held at once; one more is busy. */
export const MAX_TURNS = 200;
const APPROVALS_WAIT_MS = 2000;
/** A recording's bytes for each second of it: 64 kbit/s, far above what the board records at, and the file's own headers. */
export const maxBytesFor = (seconds: number): number => seconds * 8000 + 16 * 1024;

const digestOf = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const finished = (turn: Turn): boolean => turn.view.state === 'done' || turn.view.state === 'failed';

export type Submitted = { ok: true } | { ok: false; status: number; reason: TurnReason };

export class DeviceTurns {
    private readonly turns = new Map<string, Turn>();
    /** Which turn each ticket seen opens. A ticket is kept only as its digest. */
    private readonly byTicket = new Map<string, Turn>();

    constructor(private readonly ports: DeviceTurnsPorts) {}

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

    private sweep(): void {
        const now = this.now();
        for (const [id, turn] of this.turns) {
            if (finished(turn) && now - turn.changedAt > KEPT_MS) this.drop(id, turn);
        }
    }

    private drop(id: string, turn: Turn): void {
        this.turns.delete(id);
        for (const ticket of turn.tickets) this.byTicket.delete(ticket);
    }

    /**
     * Takes a turn: the ticket is used at Orbit first, so nobody without one gets a byte read. `read` gives the sound, at most
     * `maxBytes` of it, or null when there is more.
     */
    async submit(ticket: string, read: (maxBytes: number) => Promise<Uint8Array | null>): Promise<Submitted> {
        this.sweep();
        let redeemed: RedeemedTurn | null;
        try {
            redeemed = await this.ports.redeem(ticket);
        } catch {
            return { ok: false, status: 503, reason: 'failed' };
        }
        if (!redeemed) return { ok: false, status: 404, reason: 'unknown' };
        const bytes = await read(maxBytesFor(redeemed.seconds));
        if (!bytes) return { ok: false, status: 413, reason: 'too-long' };
        if (digestOf(bytes) !== redeemed.contentHash) return { ok: false, status: 400, reason: 'failed' };

        let turn = this.turns.get(redeemed.turnId);
        // A turn that ended in a passing trouble may be sent again; Orbit still counts it once
        if (turn && turn.view.state === 'failed' && (turn.view.reason === 'busy' || turn.view.reason === 'failed')) {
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
        if (this.turns.size >= MAX_TURNS) return { ok: false, status: 429, reason: 'busy' };
        turn = {
            turnId: redeemed.turnId,
            contentHash: redeemed.contentHash,
            tickets: new Set([digest]),
            view: { rev: 1, state: 'hearing' },
            stopped: false,
            waiting: new Set(),
            changedAt: this.now(),
        };
        this.turns.set(redeemed.turnId, turn);
        this.byTicket.set(digest, turn);
        const taken = turn;
        const held = redeemed;
        void this.run(taken, held, bytes).catch((error) => {
            this.log(`a spoken turn failed (${error instanceof Error ? error.name : 'unknown'})`);
            this.fail(taken, 'failed');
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

    stop(turn: Turn): void {
        turn.stopped = true;
        turn.sound = undefined;
    }

    /** The board showed and played the answer: Orbit lets go of what it kept, and so does this server. */
    async delivered(turn: Turn): Promise<void> {
        turn.sound = undefined;
        if (turn.noteTurnId) await this.ports.notes.delivered(turn.noteTurnId);
    }

    private set(turn: Turn, change: Partial<Omit<TurnView, 'rev'>>): void {
        turn.view = { ...turn.view, ...change, rev: turn.view.rev + 1 };
        turn.changedAt = this.now();
        for (const waiter of [...turn.waiting]) waiter();
    }

    private fail(turn: Turn, reason: TurnReason, resetsAt?: string): void {
        if (finished(turn)) return;
        this.set(turn, { state: 'failed', reason, ...(resetsAt ? { resetsAt } : {}) });
    }

    private async run(turn: Turn, held: RedeemedTurn, bytes: Uint8Array): Promise<void> {
        const { botId } = held;
        const config = await this.ports.botConfig(botId);
        if (!config || config.brick?.deleted || config.enabled === false) return this.fail(turn, 'no-brick');
        if (!config.aiProviderRef) return this.fail(turn, 'failed');
        const chatId = held.person.matrixUserId;
        // Whose chat it is: an account that never opened chat has none, and is remembered by their uuid
        const person: DmPerson = { matrixUserId: chatId ?? `device:${held.person.uuid}`, uuid: held.person.uuid, name: held.person.name || null, isGuest: false };
        const chat = chatId ? this.ports.chat : undefined;
        if (chat && chatId) {
            const may = await chat.mayTalk(botId, chatId);
            if (may === false) return this.fail(turn, 'no-brick');
            if (may === null) return this.fail(turn, 'failed');
        }

        const heard: SpokenTurn = await this.ports.notes.spokenNote({
            botId,
            userId: held.person.uuid,
            turnId: held.turnId,
            deviceId: held.deviceId,
            bytes,
            contentHash: held.contentHash,
        });
        const roomOf = async (): Promise<string | undefined> => {
            if (!chat || !chatId) return undefined;
            const room = await chat.roomToSpeakIn(botId, chatId);
            return room.ok ? room.roomId : undefined;
        };

        if (heard.kind === 'refused') {
            // Used up: the usual limit card is in their chat, as for a typed message
            if (heard.replyLimit) {
                const room = await roomOf();
                if (room && chat) await chat.deliverSpokenReply(botId, room, person, config, { text: '', media: [], replyLimit: heard.replyLimit as DmReply['replyLimit'] }).catch(() => undefined);
            }
            return this.fail(turn, heard.why, heard.resetsAt);
        }
        if (heard.kind === 'expired') return this.fail(turn, 'unknown');
        if (heard.kind === 'uncertain') return this.fail(turn, 'failed');
        if (heard.kind === 'answered') {
            turn.noteTurnId = heard.turnId;
            // Answered before (this server restarted): the kept answer again, without running or sending anything twice
            return this.answer(turn, held, heard.answer, {});
        }

        turn.noteTurnId = heard.turnId;
        const words = heard.transcript;
        if (!words.trim()) {
            await this.ports.notes.answerFailed(heard.turnId, heard.generation);
            return this.fail(turn, 'failed');
        }
        this.set(turn, { state: 'heard' });
        const room = await roomOf();
        const asker: Asker = { uuid: person.uuid, name: person.name, matrixUserId: person.matrixUserId, isGuest: false };
        const startedAt = this.now();

        let reply: DmReply | null;
        // A key said aloud is treated like one typed: never given to the model
        if (holdsAKey(words)) {
            reply = { text: keyInChatReply(detectLanguage(words)), media: [] };
        } else {
            this.set(turn, { state: 'thinking' });
            if (room && this.ports.approvals) {
                this.ports.approvals.newRequest(botId, room, asker);
                // As when they type: a card still waiting closes, and a spoken yes never approves it
                await Promise.race([this.ports.approvals.onPersonMessage(botId, room, asker), new Promise((resolve) => setTimeout(resolve, APPROVALS_WAIT_MS).unref?.())]);
            }
            const working = () => {
                if (turn.view.state === 'thinking') this.set(turn, { state: 'working' });
            };
            const progress = room && chat ? chat.spokenProgress(botId, room, person, working) : { onInterimMessage: async () => working(), onSteps: async () => working() };
            // No event time: nothing said aloud can accept a paid job offered in the chat
            reply = await this.ports.reply(botId, person, words, { spoken: true, eventId: held.turnId, ...(room ? { roomId: room } : {}), ...progress });
        }

        if (reply?.replyLimit) {
            await this.ports.notes.answerFailed(heard.turnId, heard.generation);
            if (room && chat) await chat.deliverSpokenReply(botId, room, person, config, reply).catch(() => undefined);
            return this.fail(turn, 'limit', (reply.replyLimit as { resetsAt?: string }).resetsAt);
        }
        if (!reply || reply.failed || (!reply.text && !reply.media?.length && !reply.artifacts?.length)) {
            await this.ports.notes.answerFailed(heard.turnId, heard.generation);
            return this.fail(turn, 'failed');
        }

        // The kinds are read before the send, which may hold parts back
        const made = madeKind(reply);
        let sent = false;
        if (room && chat) {
            try {
                await chat.deliverSpokenReply(botId, room, person, config, reply);
                sent = true;
            } catch (error) {
                this.log(`could not put a spoken answer in the chat (${error instanceof Error ? error.name : 'unknown'})`);
            }
        } else {
            // No chat to put it in: the person still hears it, and it is remembered as said
            reply.keep?.();
        }
        const needsOk = !!room && !!this.ports.approvals?.shownSince(botId, room, asker, startedAt);
        await this.ports.notes.answered(heard.turnId, heard.generation, reply.text).catch(() => this.log('could not keep a spoken answer at Orbit'));
        await this.answer(turn, held, reply.text, { ...(sent && made ? { made } : {}), ...(needsOk ? { needsOk } : {}) });
    }

    private async answer(turn: Turn, held: RedeemedTurn, text: string, extra: Pick<SpokenAnswer, 'made' | 'needsOk'>): Promise<void> {
        const spoken = spokenFrom(text);
        const sound = turn.stopped ? null : await this.ports.speak({ botId: held.botId, userId: held.person.uuid, turnId: held.turnId, text: spoken.said, defaultVoice: held.defaultVoice });
        if (sound && !turn.stopped) turn.sound = sound;
        this.set(turn, {
            state: 'done',
            answer: { caption: spoken.caption, more: spoken.more, ...extra },
            ...(turn.sound ? { sound: { bytes: turn.sound.byteLength, sha256: digestOf(turn.sound) } } : {}),
        });
    }
}

/** What an answer put in the chat besides its words: the first that applies. */
export function madeKind(reply: DmReply): SpokenAnswer['made'] {
    if (reply.artifacts?.length) return 'page';
    if (reply.bricks?.some((note) => note.kind === 'made' && note.made)) return 'brick';
    if (reply.media?.length) return reply.media.every((item) => item.mediaType === 'image') ? 'picture' : 'file';
    return undefined;
}
