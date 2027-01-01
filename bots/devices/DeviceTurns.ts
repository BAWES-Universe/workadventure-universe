/**
 * A turn spoken on a linked device (device link contract v2.2, parts 6, 8, 9, 10, 13), from the ticket the gateway hands over to
 * the answer the board shows and plays:
 *
 * 1. Orbit says whose turn the ticket is (one use). The sound must be the bytes that ticket was made for.
 * 2. It is heard as a voice note to the Brick: the same turn at Orbit, reserved and counted once, however often it is sent.
 * 3. On a link made on a screen that said so (`canAct`), the words are a message of theirs in their chat with the Brick
 *    (`DeviceActing.answer`): the ordinary reply path, with its memory, tools and limits, held as words said out loud are. What
 *    can't be undone is asked about first; a yes is the next hold, judged before the model is asked (server/CallReplies).
 *    Paying and deleting for good take a tap in Universe. Nothing new is made before they say yes (mcp/MakeAsks): the board
 *    shows the question with two buttons, and after a yes on them the same turn goes on to make it.
 *    On an older link the answer is talk only (`AIService.talkOnly`): no tool, nothing read from or added to the memory.
 *    Either way the words and the Brick's answer go to the owner's own chat with the Brick.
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
import type { DeviceLine } from '../matrix/MatrixDmBridge';
import type { SpeechEvidence } from '../voice/protocol';
import type { TalkAnswer } from '../ai/AIService';
import { parseEmotionsFromResponse } from '../ai/EmotionParser';
import { SPOKEN_TURN } from '../ai/brickRules';
import { instructionsFor, type DmReply } from '../server/DmReplyService';
import type { Made } from '../ai/MakeAskTool';
import type { MakeAsk } from '../mcp/MakeAsks';
import type { BotConfiguration } from '../server/AdminApiService';
import { hideSecrets } from '../server/hideSecretsInChat';
import type { SpokenNotes, SpokenTurn } from '../voice/NoteTurns';
import { detectLanguage, statusNoteContent, type NoteLanguage } from '../matrix/BotStatusNotes';
import { noLongerThan } from '../server/noLongerThan';
import { holdsAKey, keyInChatReply } from '../matrix/KeyInChat';
import { CAPTION_MAX, cutAtWord, spokenFrom } from './spokenText';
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

/** What came of a spoken yes: what the Brick said of it, or how it ended when it said nothing. */
export type YesResult = { words: string } | { ended: 'done' | 'failed' | 'unknown' };

/** The Brick's line about a spoken yes, or how it ended when there is none: whichever comes first. */
export function followingYes(
    said: { line: Promise<string>; cancel: () => void },
    onEnded: (tell: (ended: 'done' | 'failed' | 'unknown') => void) => () => void
): { result: Promise<YesResult>; cancel: () => void } {
    let tell!: (result: YesResult) => void;
    const result = new Promise<YesResult>((resolve) => (tell = resolve));
    // The words reach here while the Brick says them, so they come before the word that it is over
    void said.line.then((words) => tell({ words }));
    const stop = onEnded((ended) => tell({ ended }));
    return {
        result,
        cancel: () => {
            said.cancel();
            stop();
        },
    };
}

/** What a turn needs to be a message of theirs like any other (the chat bridge and the approvals). */
export interface DeviceActing {
    /** The line, answered in their chat as their message would be. Undefined when no reply was made. */
    answer(roomId: string, matrixUserId: string, line: DeviceLine & { eventId: string; words: string }): Promise<DmReply | undefined>;
    /**
     * What comes of a spoken yes to that card: the Brick's line about it, or else, once it is over with no line, how it
     * ended. `cancel` once it is no longer waited for.
     */
    followUp(card: string): { result: Promise<YesResult>; cancel: () => void };
    /** The question being asked out loud here, if any. */
    question(botId: string, roomId: string, person: { uuid: string }): string | undefined;
    /** That question is about something only a tap does: the board says so from the start. */
    needsTap(botId: string, roomId: string, person: { uuid: string }): boolean;
    /** That question was played to its end: a yes may answer it now. */
    heard(botId: string, roomId: string, person: { uuid: string }, question: string): void;
    /** The question is no longer open out loud: their device moved on to another Brick. */
    drop(botId: string, roomId: string, person: { uuid: string }): void;
    /** The card waiting for their tap that went into the chat since then, in a line. */
    cardSince(roomId: string, at: number): string | undefined;
    /** The questions asked before making something new (mcp/MakeAsks), as the device answers them. */
    makes?: {
        get(id: string): MakeAsk | undefined;
        /** Their yes: the ask, once. Undefined when it was answered or closed already. */
        yes(id: string): MakeAsk | undefined;
        no(id: string): void;
        onEnd(id: string, tell: () => void): () => void;
    };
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
    acting?: DeviceActing;
    /** Whether a voice is in the recording. Asked only while a question waits for their yes. */
    voiceIn?(bytes: Uint8Array): Promise<SpeechEvidence>;
    chat?: SpokenChat;
    speak(input: SpeakInput): Promise<Buffer | null>;
    now?: () => number;
    log?(message: string): void;
}

export type TurnReason = 'too-long' | 'limit' | 'busy' | 'no-hearing' | 'no-brick' | 'unknown' | 'failed';

export interface SpokenAnswer {
    caption: string;
    more: boolean;
    /** Something waits for their tap in Universe. */
    needsOk?: boolean;
    /** The question before something new is made. Always with `needsOk`, so that an older board says so. `here`: it would run on the device. */
    ask?: { title: string; place: 'universe' | 'here' };
    /** What waits for their tap, in a few words. Only with `needsOk`. */
    tap?: string;
    /** What was just made. */
    made?: Made;
}

/** What the gateway reads of a turn. `rev` goes up with every change. */
export interface TurnView {
    rev: number;
    state: 'hearing' | 'heard' | 'thinking' | 'working' | 'done' | 'failed';
    reason?: TurnReason;
    resetsAt?: string;
    answer?: SpokenAnswer;
    sound?: { bytes: number; sha256: string };
    /** The question this turn asked was answered somewhere else: its buttons go. */
    over?: true;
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
    /** When the hold began, by the server's clock. Unset when the gateway didn't say: no yes of it counts. */
    startedAt?: number;
    /** Set while the line is with the reply path: at the deadline the board is told so, and the work goes on. */
    onDeadline?: () => Promise<void>;
    /** The question this turn's sound asks, whole: once the board says it played to its end, a yes may answer it. */
    asks?: { botId: string; roomId: string; person: { uuid: string }; question: string };
    /** The question whose buttons may be on the device. `said`: what the device answered, which counts once. */
    ask?: { id: string; held: RedeemedTurn; tapJobs?: true; said?: 'yes' | 'no' | 'later'; forget: () => void };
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

/**
 * Whether the words of paying and deleting can be told apart in what was heard (TapOnly.ts reads English and Arabic alone). A
 * language the hearing did not say counts as not.
 */
const readsForTapping = (language: string | undefined): boolean => ['en', 'ar'].includes((language ?? '').split(/[-_]/)[0].toLowerCase());

/** Said and written when an answer is not ready within the turn's time, or comes by itself. */
const ON_IT: Record<NoteLanguage, string> = {
    en: "I'm on it, I'll put it in our chat.",
    ar: 'أعمل على ذلك، وسأضعه في محادثتنا.',
    ca: "M'hi poso, ho deixaré al nostre xat.",
    de: 'Ich kümmere mich darum und schreibe es in unseren Chat.',
    es: 'Estoy en ello, lo pondré en nuestro chat.',
    fr: "Je m'en occupe, je le mettrai dans notre discussion.",
    it: 'Ci penso io, lo metto nella nostra chat.',
    ja: '対応中です。チャットに入れておきます。',
    ko: '처리 중이에요. 우리 채팅에 올려 둘게요.',
    nl: 'Ik ben ermee bezig, ik zet het in onze chat.',
    pt: 'Estou tratando disso, vou colocar no nosso chat.',
    zh: '我正在处理，会发到我们的聊天里。',
};

/** Said and written when the Brick had no words of its own for how what they said yes to ended. */
const ENDED: Record<NoteLanguage, Record<'done' | 'failed' | 'unknown', string>> = {
    en: { done: 'Done.', failed: "That didn't work.", unknown: "I can't tell if that went through." },
    ar: { done: 'تم.', failed: 'لم ينجح ذلك.', unknown: 'لا أستطيع معرفة إن كان ذلك قد تم.' },
    ca: { done: 'Fet.', failed: 'No ha funcionat.', unknown: "No sé si s'ha arribat a fer." },
    de: { done: 'Erledigt.', failed: 'Das hat nicht geklappt.', unknown: 'Ich kann nicht sagen, ob das durchgegangen ist.' },
    es: { done: 'Hecho.', failed: 'No ha funcionado.', unknown: 'No sé si se ha llegado a hacer.' },
    fr: { done: "C'est fait.", failed: "Ça n'a pas marché.", unknown: "Je ne peux pas dire si c'est passé." },
    it: { done: 'Fatto.', failed: 'Non ha funzionato.', unknown: 'Non so se è andata a buon fine.' },
    ja: { done: '完了しました。', failed: 'うまくいきませんでした。', unknown: '実行できたかどうか分かりません。' },
    ko: { done: '완료했어요.', failed: '잘 되지 않았어요.', unknown: '처리됐는지 확인할 수 없어요.' },
    nl: { done: 'Gedaan.', failed: 'Dat is niet gelukt.', unknown: 'Ik kan niet zien of het is gelukt.' },
    pt: { done: 'Feito.', failed: 'Não funcionou.', unknown: 'Não consigo saber se foi feito.' },
    zh: { done: '完成了。', failed: '没有成功。', unknown: '我无法确认是否已经完成。' },
};

/** As much of a waiting card as the board shows. */
const TAP_MAX = 32;

/** A card's title as the board says what waits for a tap: nothing where it holds a key. */
function tapWords(line: string | undefined): string | undefined {
    const title = line?.split(' · ')[0].replace(/\s+/g, ' ').trim().replace(/\s*[?؟]+$/, '');
    if (!title || hideSecrets(title) !== title) return undefined;
    return cutAtWord(title, TAP_MAX);
}

/** The line for a yes on the card that made nothing. */
export const notMadeLine = (words: string): string => ENDED[detectLanguage(words)].failed;

/** The answer as the board reads it: built here alone, for a turn's first answer and for the one after a yes. */
function answerFor(said: { caption: string; more: boolean }, extra: Omit<SpokenAnswer, 'caption' | 'more'>): SpokenAnswer {
    const { needsOk, ask, tap, made } = extra;
    return { caption: said.caption, more: said.more, ...(needsOk ? { needsOk } : {}), ...(ask ? { ask } : {}), ...(tap ? { tap } : {}), ...(made ? { made } : {}) };
}

const digestOf = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const finished = (turn: Turn): boolean => turn.view.state === 'done' || turn.view.state === 'failed';

export type Submitted = { ok: true } | { ok: false; status: number; reason: TurnReason };

export class DeviceTurns {
    private readonly turns = new Map<string, Turn>();
    /** The Brick whose question each device last heard: another Brick's turn drops it. */
    private readonly askedOn = new Map<string, NonNullable<Turn['asks']>>();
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
        turn.ask?.forget();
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
    async submit(ticket: string, read: (maxBytes: number) => Promise<Uint8Array | null>, heldMs?: number): Promise<Submitted> {
        if (this.closing) return { ok: false, status: 429, reason: 'busy' };
        const startedAt = heldMs === undefined ? undefined : this.now() - heldMs;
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
            ...(startedAt === undefined ? {} : { startedAt }),
        };
        this.turns.set(redeemed.turnId, turn);
        this.byTicket.set(digest, turn);
        const taken = turn;
        const held = redeemed;
        let deadline: NodeJS.Timeout | undefined;
        // Over the deadline the turn is over and its place is free, whether or not something it asked for ever answers
        const overdue = new Promise<void>((resolve) => {
            deadline = setTimeout(() => {
                // A reply at work is not thrown away: the board hears it is on the way, and it lands in the chat
                if (taken.onDeadline) {
                    void taken.onDeadline().catch(() => this.fail(taken, 'failed')).finally(resolve);
                    return;
                }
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
        // A turn that asked is still looked at after its answer: its buttons may go
        const open = !!turn.ask && !turn.ask.said && !turn.view.over;
        if (turn.view.rev <= after && (!finished(turn) || open)) {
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

    /**
     * The board showed and played the answer: Orbit lets go of what it kept, and so does this server. `whole`: the board says the
     * voice played to its natural end on a working speaker, so a question in it was heard.
     */
    async delivered(turn: Turn, whole = false): Promise<void> {
        if (whole && turn.asks) this.ports.acting?.heard(turn.asks.botId, turn.asks.roomId, turn.asks.person, turn.asks.question);
        turn.asks = undefined;
        this.release(turn);
        if (turn.noteTurnId) await this.ports.notes.delivered(turn.noteTurnId);
    }

    /**
     * Their button under "shall I make it?", once for a question. `later` leaves it to the card in their chat. A yes goes on in
     * the same turn: working, then one more answer.
     */
    say(turn: Turn, say: 'yes' | 'no' | 'later'): void {
        const asked = turn.ask;
        const makes = this.ports.acting?.makes;
        if (!asked || asked.said || !makes) return;
        asked.said = say;
        // The device's own answer is not one it needs to be told about
        asked.forget();
        if (say === 'later') return;
        if (say === 'no') return makes.no(asked.id);
        const ask = makes.yes(asked.id);
        // Answered in the chat a moment before
        if (!ask) return this.over(turn);
        const work = this.make(turn, asked, ask)
            .catch((error: unknown) => {
                this.log(`making what was said yes to failed (${error instanceof Error ? error.name : 'unknown'})`);
                this.fail(turn, 'failed');
            })
            .finally(() => {
                turn.running = false;
                this.working.delete(work);
            });
        this.working.add(work);
    }

    /** The turn's question was answered somewhere else. */
    private over(turn: Turn): void {
        this.change(turn, { ...turn.view, over: true });
    }

    /** A new view of a turn, over or not, and those who wait for one are told. */
    private change(turn: Turn, view: TurnView): void {
        turn.view = { ...view, rev: turn.view.rev + 1 };
        turn.changedAt = this.now();
        for (const waiter of [...turn.waiting]) waiter();
    }

    /**
     * What they said yes to on the device: a message of theirs in their chat, their first words, with leave to make that one
     * thing. A stop or a new hold only takes the answer off the board: what they said yes to is still made, as after a yes on
     * the card. Unlinked by now, nothing is. The answer is read, not heard: Orbit makes one sound for a turn.
     */
    private async make(turn: Turn, asked: NonNullable<Turn['ask']>, ask: MakeAsk): Promise<void> {
        const acting = this.ports.acting!;
        const { held } = asked;
        const { botId } = held;
        const chatId = held.person.matrixUserId;
        const chat = this.ports.chat;
        turn.running = true;
        this.release(turn);
        const { answer: _asked, over: _over, ...view } = turn.view;
        this.change(turn, { ...view, state: 'working' });
        const linked = async (): Promise<boolean> => (await this.stillLinked(held.turnId)) === true;
        const config = await this.ports.botConfig(botId);
        if (!config || !chat || !chatId) return this.fail(turn, 'failed');
        if (!(await linked())) return this.fail(turn, 'unknown');
        const room = await chat.roomToSpeakIn(botId, chatId);
        if (!room.ok) return this.fail(turn, 'failed');
        const language = detectLanguage(ask.words);
        /** The line on the board, and in their chat unless the reply path has written it there. */
        const show = async (text: string, written: boolean, extra: Omit<SpokenAnswer, 'caption' | 'more'> = {}): Promise<void> => {
            if (!written) {
                await chat
                    .deliverSpokenReply(botId, room.roomId, chatId, config, { text }, linked)
                    .catch((error: unknown) => this.log(`could not put a spoken answer in the chat (${error instanceof Error ? error.name : 'unknown'})`));
            }
            this.set(turn, { state: 'done', answer: answerFor(spokenFrom(text), extra) });
        };
        const late = setTimeout(() => void show(ON_IT[language], false), this.limits.deadlineMs);
        late.unref?.();
        let started = false;
        const began = this.now();
        let reply: DmReply | undefined;
        try {
            reply = await acting.answer(room.roomId, chatId, {
                eventId: `$make-${ask.id}`,
                words: ask.words,
                via: ask.via,
                heard: { speech: 'unknown', ...(asked.tapJobs ? { tapJobs: true as const } : {}) },
                live: linked,
                stillOn: async () => started || (started = await linked()),
                started: () => started,
                make: { kind: ask.kind, title: ask.title, ...(ask.artifactId ? { artifactId: ask.artifactId } : {}) },
            });
        } catch (error) {
            clearTimeout(late);
            this.log(`a reply for what was said yes to failed (${error instanceof Error ? error.name : 'unknown'})`);
            if (finished(turn)) return;
            return show(started ? String(statusNoteContent('unsure', language, config.name).body) : ENDED[language].failed, false);
        }
        clearTimeout(late);
        // Past the deadline the board has had its line, and the reply is in the chat
        if (finished(turn)) return;
        if (reply?.replyLimit) return this.fail(turn, 'limit', reply.replyLimit.resetsAt);
        if (!reply || reply.failed || reply.answeredTogether === false) {
            return show(started ? String(statusNoteContent('unsure', language, config.name).body) : ENDED[language].failed, started && !!reply);
        }
        const text = reply.answeredTogether ? '' : hideSecrets(parseEmotionsFromResponse(reply.text).cleanedResponse).trim();
        const needsOk = !!reply.needsTap || acting.cardSince(room.roomId, began) !== undefined;
        const tap = needsOk ? tapWords(reply.tapIn ?? acting.cardSince(room.roomId, began)) : undefined;
        await show(text || (reply.made ? ENDED[language].done : ON_IT[language]), !!text, {
            ...(needsOk ? { needsOk: true } : {}),
            ...(tap ? { tap } : {}),
            ...(reply.made ? { made: reply.made } : {}),
        });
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

    /** Whether the link and the Brick are still as the turn began, asked again when Orbit can't say. */
    private async stillLinked(turnId: string, stopped?: AbortSignal): Promise<boolean | null> {
        for (let attempt = 0; ; attempt++) {
            const live = await this.ports.live(turnId);
            const wait = this.limits.askAgainMs[attempt];
            if (live !== null || wait === undefined) return live;
            await new Promise<void>((resolve) => setTimeout(resolve, wait).unref?.());
            if (stopped?.aborted) return null;
        }
    }

    /**
     * Asked before every step that costs something or leaves something behind. False ends the turn. A clear no ends it at
     * once; no answer is asked again, so that one missed ask does not throw away an answer that was paid for.
     */
    private async goOn(turn: Turn): Promise<boolean> {
        if (turn.stop.signal.aborted) return false;
        const live = await this.stillLinked(turn.turnId, turn.stop.signal);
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
        // Nothing is heard or answered that can't be written in their own chat with this Brick
        if (!chatId) return this.fail(turn, 'no-brick');
        if (!chat) return this.fail(turn, 'failed');
        const may = await chat.mayTalk(botId, chatId);
        if (may === false) return this.fail(turn, 'no-brick');
        if (may === null) return this.fail(turn, 'failed');
        const ownRoom = () => chat.roomToSpeakIn(botId, chatId).catch(() => ({ ok: false as const, reason: 'unsure' }));
        // No chat, or not allowed: saying it again would not help, so the board sends them to Universe. It could not tell: again may
        const noRoom = (reason: string) => this.fail(turn, reason === 'unsure' ? 'failed' : 'no-brick');
        const before = await ownRoom();
        if ('reason' in before) return noRoom(before.reason);
        /** The person's own chat with the Brick, asked each time: making an answer takes a while, and someone may have joined it. */
        const inOwnChat = async (what: string, send: (chat: SpokenChat, roomId: string, ownerId: string) => Promise<void>): Promise<void> => {
            try {
                if (!(await this.goOn(turn))) return;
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
        const acting = held.canAct ? this.ports.acting : undefined;
        const giveUp = () => this.ports.notes.answerFailed(heard.turnId, heard.generation);
        if (!words.trim() || !(await this.goOn(turn))) {
            await giveUp();
            return this.fail(turn, 'failed');
        }
        // Asked again: hearing takes a while, and someone may have joined the chat
        const room = await ownRoom();
        if ('reason' in room) {
            await giveUp();
            return noRoom(room.reason);
        }
        this.set(turn, { state: 'heard' });

        if (acting && !holdsAKey(words)) return this.act(turn, held, heard, room.roomId, chatId, config, bytes, inOwnChat, post);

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

    /** The turn as a message of theirs: the ordinary reply path, and what a spoken yes approved. */
    private async act(
        turn: Turn,
        held: RedeemedTurn,
        heard: Extract<SpokenTurn, { kind: 'heard' }>,
        roomId: string,
        chatId: string,
        config: BotConfiguration,
        bytes: Uint8Array,
        inOwnChat: (what: string, send: (chat: SpokenChat, roomId: string, ownerId: string) => Promise<void>) => Promise<void>,
        post: (reply: Pick<DmReply, 'text' | 'replyLimit'>) => Promise<void>
    ): Promise<void> {
        const acting = this.ports.acting!;
        const { botId } = held;
        const words = heard.transcript;
        const person = { uuid: held.person.uuid };
        /**
         * Set once this turn may have done something: Orbit is told the turn is used before that happens, so the same turn sent
         * again, after a restart too, is never run a second time. From then on there is no second record of it.
         */
        let used: Promise<boolean> | undefined;
        let usedUp = false;
        const use = (): Promise<boolean> =>
            (used ??= this.ports.notes.answered(heard.turnId, heard.generation, '').then(
                () => (usedUp = true),
                () => {
                    this.log('could not keep a spoken turn at Orbit');
                    return false;
                }
            ));
        const keep = async (text: string): Promise<void> => {
            if (usedUp) return;
            await this.ports.notes.answered(heard.turnId, heard.generation, text).catch(() => this.log('could not keep a spoken answer at Orbit'));
        };
        const giveUp = async (): Promise<void> => {
            if (!usedUp) await this.ports.notes.answerFailed(heard.turnId, heard.generation);
        };
        // Swiped to another Brick: what the last one asked is not open out loud any more
        const before = this.askedOn.get(held.deviceId);
        if (before && before.botId !== botId) {
            acting.drop(before.botId, before.roomId, before.person);
            this.askedOn.delete(held.deviceId);
        }
        // The detector is only asked while something waits for their yes
        const speech: SpeechEvidence = acting.question(botId, roomId, person) && this.ports.voiceIn ? await this.ports.voiceIn(bytes).catch(() => 'unknown' as const) : 'unknown';
        // Before the reply, so that the chat has them in order
        await inOwnChat('the spoken words', (chat, room, ownerId) => chat.deliverSpokenWords(botId, room, ownerId, heard.turnId, words, () => this.goOn(turn)));
        if (!(await this.goOn(turn))) return giveUp();
        this.set(turn, { state: 'working' });

        /** The one line for the board when the answer is not here to say: written too, so both are the same words. */
        const onIt = async (): Promise<void> => {
            turn.onDeadline = undefined;
            const text = ON_IT[detectLanguage(words)];
            await post({ text });
            await this.answer(turn, held, text);
        };
        /** Waits for what comes of a yes, from before it is taken. */
        let yes: ReturnType<DeviceActing['followUp']> | undefined;
        let started = false;
        /**
         * The reply failed after something may have been done: never "try again", which would have them ask twice. The chat's
         * own note for that is what is said; `written`: the reply path has put it in the chat.
         */
        const cutOff = async (written: boolean): Promise<void> => {
            turn.onDeadline = undefined;
            const text = String(statusNoteContent('unsure', detectLanguage(words), config.name).body);
            if (!written) await post({ text });
            await this.answer(turn, held, text);
        };
        turn.onDeadline = onIt;
        try {
            const began = this.now();
            const mayStart = async (): Promise<boolean> => {
                if (started) return true;
                if (!(await this.goOn(turn)) || !(await use())) return false;
                return (started = true);
            };
            const reply = await acting.answer(roomId, chatId, {
                // Made from the device turn's own id: whatever this starts is keyed by it, and starts once
                eventId: `$device-${held.turnId}`,
                words,
                via: `${held.deviceId}:${held.linkNumber ?? 0}`,
                heard: { ...(turn.startedAt === undefined ? {} : { startedAt: turn.startedAt }), speech, ...(readsForTapping(heard.language) ? {} : { tapJobs: true }) },
                live: () => this.goOn(turn),
                // Stopped or unlinked before anything was done: nothing is. Once something started, the reply finishes it
                stillOn: mayStart,
                started: () => started,
                expect: (card) => {
                    yes?.cancel();
                    yes = acting.followUp(card);
                },
            });

            if (reply?.replyLimit) {
                await giveUp();
                return this.fail(turn, 'limit', reply.replyLimit.resetsAt);
            }
            const empty = !!reply && !reply.spokenYes && reply.answeredTogether === undefined && !reply.text && !reply.media?.length && !reply.artifacts?.length;
            if (!reply || reply.failed || reply.answeredTogether === false || empty) {
                if (started) return await cutOff(!!reply);
                await giveUp();
                return this.fail(turn, 'failed');
            }
            let text: string;
            if (reply.spokenYes) {
                started = true;
                await use();
                // What their yes did comes by itself, as after a tap. Not here in time: the deadline says it is on the way
                const end: YesResult = yes ? await yes.result : { ended: 'unknown' };
                text = 'words' in end ? hideSecrets(parseEmotionsFromResponse(end.words).cleanedResponse).trim() : '';
                if (!text) {
                    text = ENDED[detectLanguage(words)]['words' in end ? 'unknown' : end.ended];
                    await post({ text });
                }
            } else text = reply.answeredTogether ? '' : hideSecrets(parseEmotionsFromResponse(reply.text).cleanedResponse).trim();
            // Past the deadline the board has had its line, and the reply is in the chat
            if (finished(turn)) return keep(turn.view.answer?.caption ?? '');
            turn.onDeadline = undefined;
            const question = acting.question(botId, roomId, person);
            const asked = question && text.includes(question) ? { botId, roomId, person, question } : undefined;
            // A card that waits for them, unless a spoken yes can answer it
            const card = acting.cardSince(roomId, began);
            const needsOk = !!reply.needsTap || (card !== undefined && (!asked || acting.needsTap(botId, roomId, person)));
            const tap = needsOk ? tapWords(reply.tapIn ?? card) : undefined;
            // Asked before making something, and not answered in the chat already: the buttons
            const making = reply.makeAsk ? acting.makes?.get(reply.makeAsk) : undefined;
            if (!text) {
                // Answered with no words here (with another message, or a card alone): it is in the chat
                text = ON_IT[detectLanguage(words)];
                await post({ text });
            }
            await keep(turn.stop.signal.aborted ? '' : text);
            await this.answer(turn, held, text, {
                needsOk: needsOk || !!making,
                ...(asked ? { asks: asked } : {}),
                ...(tap ? { tap } : {}),
                ...(making ? { ask: { title: making.title, place: 'universe' as const } } : {}),
                ...(making ? { open: { id: making.id, held, ...(readsForTapping(heard.language) ? {} : { tapJobs: true as const }) } } : {}),
                ...(reply.made ? { made: reply.made } : {}),
            });
        } catch (error) {
            if (started) {
                this.log(`a spoken turn failed (${error instanceof Error ? error.name : 'unknown'})`);
                return await cutOff(false);
            }
            await giveUp();
            throw error;
        } finally {
            turn.onDeadline = undefined;
            yes?.cancel();
        }
    }

    private async answer(
        turn: Turn,
        held: RedeemedTurn,
        text: string,
        extra: { asks?: Turn['asks']; open?: Omit<NonNullable<Turn['ask']>, 'said' | 'forget'> } & Omit<SpokenAnswer, 'caption' | 'more'> = {}
    ): Promise<void> {
        if (finished(turn) || !(await this.goOn(turn))) return;
        const first = spokenFrom(text);
        const asks = extra.asks;
        // A question is said whole, or a yes could not answer it: where the first sentences do not hold it, it is what is said
        const spoken = asks && !first.said.includes(asks.question) ? { said: asks.question, caption: cutAtWord(asks.question, CAPTION_MAX), more: true } : first;
        let cut = false;
        const sound = spoken.said
            ? await this.ports.speak({ botId: held.botId, userId: held.person.uuid, turnId: held.turnId, text: spoken.said, defaultVoice: held.defaultVoice, signal: turn.stop.signal, stillOn: () => this.goOn(turn), onCut: () => (cut = true) })
            : null;
        if (turn.stop.signal.aborted) return;
        if (sound) this.keepSound(turn, sound);
        if (asks && turn.sound && !cut) {
            turn.asks = asks;
            this.askedOn.set(held.deviceId, asks);
        }
        const open = extra.open;
        // Before the view goes out, so that a look taken on it waits for the answer to the question
        if (open) turn.ask = { ...open, forget: () => undefined };
        this.set(turn, {
            state: 'done',
            answer: answerFor(spoken, extra),
            ...(turn.sound ? { sound: { bytes: turn.sound.byteLength, sha256: digestOf(turn.sound) } } : {}),
        });
        // Told at once when it was answered while the sound was made
        if (turn.ask && open) turn.ask.forget = this.ports.acting!.makes!.onEnd(open.id, () => this.over(turn));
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
