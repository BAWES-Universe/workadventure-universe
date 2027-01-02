/**
 * When things happen in a reply: it starts, a message that arrives meanwhile is checked, it is stopped, others wait, it ends. It
 * never learns which place it is in: the connector says how words are said there.
 *
 * There is one turn for each person in each chat. A message that arrives while their reply is being written is weighed at once by the
 * interruption classifier (game #315), ahead of the reply it may stop or change. The classifier's four outcomes stay as designed:
 * cancel stops the reply and drops what waited, update stops it and is answered next, answer is said right after the reply, queue
 * waits and is answered in order.
 */
import { RunningReplies, soon, type ReplyOwner, type ReplyRecords, type RunningReply } from './ReplyRecords';

export const ALREADY_FINISHED_LINE = 'That one had already finished.';
const ALREADY_FINISHED_LINE_AR = 'كان ذلك الرد قد اكتمل.';
/** In the language of the message it answers. */
export const alreadyFinishedLine = (asked: string): string => (/\p{Script=Arabic}/u.test(asked) ? ALREADY_FINISHED_LINE_AR : ALREADY_FINISHED_LINE);
/**
 * What a stopped reply says about App actions that had already left (the person must not think Stop took them back), in the language
 * of the message it was answering. Empty when nothing had.
 */
export function wentOutLines(out: { done: string[]; maybe: string[] } | undefined, asked: string): string {
    if (!out) return '';
    const arabic = /\p{Script=Arabic}/u.test(asked);
    const list = (names: string[]) => names.join(arabic ? '، ' : ', ');
    return [
        out.done.length ? (arabic ? `قبل الإيقاف كان هذا قد تم بالفعل: ${list(out.done)}.` : `This had already been done before you stopped: ${list(out.done)}.`) : '',
        out.maybe.length
            ? arabic
                ? `ربما تم هذا بالفعل: ${list(out.maybe)}. سأتحقق قبل أن أعيده.`
                : `This may already have gone out: ${list(out.maybe)}. I'll check before doing it again.`
            : '',
    ]
        .filter(Boolean)
        .join('\n');
}
/** Messages past this many that wait are still kept and answered; they get no acknowledgement of their own, as on the map (#315). */
export const ACKED_WAITING = 3;
/** A message taken in that never had its turn here is let go of after this long (the inbox gives up on it after a day). */
const ARRIVAL_KEPT_MS = 24 * 60 * 60 * 1000;
/** How many replies' order is kept. */
const REPLIES_KEPT = 5000;

/** The one shortcut in front of the classifier (#315, phase 2): these words with nothing else. Never instead of it. */
const BARE_STOP = /^\s*(?:stop|cancel|never ?mind)\s*[.!]*\s*$/i;
export const isBareStop = (words: string): boolean => BARE_STOP.test(words);

export type MidReplyAction = 'cancel' | 'update' | 'answer' | 'queue';

/** A message as it arrives. */
export interface Arrival {
    id: string;
    chat: string;
    askerId: string;
    /** The asker's own words. Absent when there are none to weigh (a tap, a file with no words, something forwarded): it waits. */
    words?: string;
    /** Typed words alone, which may be answered together with others that waited. */
    plain?: boolean;
}

export interface WeighHooks {
    classify(task: string, words: string): Promise<{ action: MidReplyAction; message: string }>;
    /**
     * Says the Brick's words to this person here, with the checks every send has. `asked` is what they had written, when these
     * words are all it gets: both are then remembered. Empty when the message still has its own turn. False when the words are not
     * known to have reached the chat.
     */
    say(words: string, asked: string): Promise<boolean | void>;
    /** Only where another server may be writing the reply: whose it would be, and how that server is told of a Stop. */
    elsewhere?: { owner(): Promise<ReplyOwner | null>; tell(replyId: string, keepWaiting?: boolean): Promise<void> };
}

/** What a message that was weighed comes to, at its own turn. */
export interface Verdict {
    /** `done`: nothing more to answer. `reply`: answered now. */
    take: 'done' | 'reply';
    /** Said before its reply: the classifier's words leading into the new answer. */
    lead?: string;
    /** Said now: the reply it was about was on another server, so it could not be said as that one ended. */
    say?: string;
    /** `say` is the answer to the message: when it does not reach the chat, the message still wants one. */
    answers?: boolean;
    /** Its words as edited while it waited. */
    edited?: string;
}

interface Arrived {
    id: string;
    key: string;
    at: number;
    words: string;
    plain: boolean;
    /** The reply being written when it arrived; unknown while another server's is looked up. */
    replyId?: string;
    action?: MidReplyAction;
    verdict: Promise<Verdict>;
    /** Stopped with the reply, or deleted while it waited. */
    removed?: boolean;
    /** Its quick answer did not reach the chat: it is answered at its own turn like any other. */
    unsaid?: boolean;
    edited?: string;
    /** The message whose reply also answers this one; `answered` once that reply got out. */
    together?: string;
    answered?: boolean;
}

const keyOf = (chat: string, askerId: string): string => JSON.stringify([chat, askerId]);
const warn = (what: string, error: unknown): void => console.warn(`[SharedTurn] ${what}:`, error instanceof Error ? error.message : error);

/** A reply from its start until it is out. */
export class Turn {
    private state: 'writing' | 'sending' | 'over' = 'writing';
    /** Lines waiting for the reply to be out, each with the message it answers. */
    private after: Array<{ id: string; say: () => Promise<void> }> = [];
    /** Stops still being settled: what they take back isn't known until the record has answered. */
    private stops: Promise<unknown> = Promise.resolve();

    constructor(
        readonly key: string,
        readonly task: string,
        readonly running: RunningReply,
        private readonly ended: (turn: Turn) => void
    ) {}

    get writing(): boolean {
        return this.state === 'writing';
    }

    /** The words are final: nothing is stopped or changed from here on. */
    written(): void {
        if (this.state !== 'writing') return;
        this.state = 'sending';
        this.running.close();
    }

    /** Said once this reply is out; at once when it already is. */
    async later(id: string, say: () => Promise<void>): Promise<void> {
        if (this.state !== 'over') {
            this.after.push({ id, say });
            return;
        }
        await say().catch((error: unknown) => warn('Could not say a line', error));
    }

    /** Nothing waiting is said until this Stop is settled. */
    hold(stop: Promise<unknown>): void {
        this.stops = Promise.all([this.stops, stop.catch(() => undefined)]);
    }

    /** A Stop takes the quick answers that were waiting with it: those to messages from before it. */
    dropLater(ids: ReadonlySet<string>): void {
        this.after = this.after.filter((line) => !ids.has(line.id));
    }

    /** The reply is out, however it went. */
    async end(): Promise<void> {
        if (this.state === 'over') return;
        this.written();
        this.state = 'over';
        this.ended(this);
        await this.stops;
        for (const { say } of this.after.splice(0)) await say().catch((error: unknown) => warn('Could not say a line', error));
    }
}

export class SharedTurns {
    private readonly running: RunningReplies;
    private readonly turns = new Map<string, Turn>();
    /** Messages weighed and not yet at their turn, in the order they arrived. */
    private readonly arrivals = new Map<string, Arrived>();
    /** The order replies were first seen in here: a Stop of an earlier one takes nothing that waits for a later one. */
    private readonly order = new Map<string, number>();
    private replies = 0;

    constructor(
        private readonly records: ReplyRecords,
        lookEveryMs?: number
    ) {
        this.running = new RunningReplies(records, lookEveryMs);
    }

    /** A reply begins. `task` is what it is answering. */
    begin(owner: ReplyOwner, task: string): Turn {
        const key = keyOf(owner.chat, owner.askerId);
        const turn = new Turn(key, task, this.running.begin(owner, task), (ended) => {
            if (this.turns.get(key) === ended) this.turns.delete(key);
        });
        this.turns.set(key, turn);
        this.seen(turn.running.replyId);
        return turn;
    }

    /** A message arrived. It is weighed while a reply is being written for this person here; otherwise it is an ordinary message. */
    arrive(arrival: Arrival, hooks: WeighHooks): void {
        if (this.arrivals.has(arrival.id)) return;
        const key = keyOf(arrival.chat, arrival.askerId);
        const turn = this.turns.get(key);
        // A reply whose words are final, or that was stopped, has nothing left to change
        if (turn && (!turn.writing || turn.running.signal.aborted)) return;
        if (!turn && !hooks.elsewhere) return;
        this.sweep();
        const entry: Arrived = {
            id: arrival.id,
            key,
            at: Date.now(),
            words: arrival.words ?? '',
            plain: !!arrival.plain,
            replyId: turn?.running.replyId,
            verdict: Promise.resolve<Verdict>({ take: 'reply' }),
        };
        this.arrivals.set(arrival.id, entry);
        entry.verdict = this.weigh(entry, arrival, turn, hooks).catch((error: unknown): Verdict => {
            warn('Could not weigh a message', error);
            return { take: 'reply' };
        });
    }

    private async weigh(entry: Arrived, arrival: Arrival, turn: Turn | undefined, hooks: WeighHooks): Promise<Verdict> {
        const words = arrival.words;
        let task = turn?.task;
        let replyId = turn?.running.replyId;
        if (!turn) {
            // One deadline for the whole look: a store that doesn't answer leaves this an ordinary message
            ({ replyId, task } = await soon(this.replyElsewhere(hooks), { replyId: undefined, task: undefined }));
        }
        // No reply is being written: it is an ordinary message, and nothing is kept of it
        if (replyId === undefined || task === undefined) {
            this.arrivals.delete(entry.id);
            return { take: 'reply' };
        }
        entry.replyId = replyId;
        this.seen(replyId);
        entry.action = 'queue';
        if (words === undefined) return { take: 'reply' };

        const { action, message } = isBareStop(words)
            ? { action: 'cancel' as const, message: '' }
            : await hooks.classify(task, words).catch(() => ({ action: 'queue' as const, message: '' }));
        // Stopped with the reply while it was weighed, or deleted
        if (entry.removed) return { take: 'done' };
        entry.action = action;
        const line = message.trim();
        // `undefined`: the store didn't answer, so nothing is claimed either way
        const writing = turn
            ? turn.writing
            : await soon(
                  this.records.taskOf(replyId).then((still) => still !== null),
                  undefined
              );
        const stop = (keepWaiting = false) => this.stop(arrival.chat, arrival.askerId, replyId, hooks.elsewhere?.tell, { before: entry.id, keepWaiting });
        const said = async (text: string): Promise<Verdict> => {
            const answers = action === 'answer';
            if (!turn) return { take: 'done', say: text, ...(answers ? { answers } : {}) };
            await turn.later(entry.id, async () => {
                // An answer to a message since deleted is not said; one since edited answers the old words, so it is asked afresh at its turn
                if (answers && (entry.removed || entry.edited !== undefined)) {
                    entry.unsaid = true;
                    return;
                }
                let reached = false;
                try {
                    reached = (await hooks.say(text, words)) !== false;
                } finally {
                    if (!reached && answers) entry.unsaid = true;
                }
            });
            return { take: 'done' };
        };

        switch (action) {
            case 'cancel': {
                const stopped = writing && (await stop());
                // Not known to have stopped or finished: the message gets its own turn
                if (stopped === undefined) return { take: 'reply' };
                const answer = stopped ? line : alreadyFinishedLine(words);
                return answer ? said(answer) : { take: 'done' };
            }
            case 'update': {
                // What already waited stays; only the reply being written is given up
                const stopped = writing && (await stop(true));
                return { take: 'reply', ...(stopped && line ? { lead: line } : {}) };
            }
            case 'answer':
                return line ? said(line) : { take: 'reply' };
            default:
                if (writing && line && this.waitingBefore(entry) < ACKED_WAITING) {
                    // Nothing was asked and answered yet: the message itself is remembered at its turn
                    await hooks.say(line, '').catch((error: unknown) => warn('Could not say a line', error));
                }
                return { take: 'reply' };
        }
    }

    /**
     * Stops that reply, if it is theirs and still being written: a button, a typed word and the classifier all come here.
     * What waited behind it goes with it (#315, "stop everything"), except for an update (`keepWaiting`). What arrived after the
     * message that said so (`before`) is new and stays.
     */
    async stop(
        chat: string,
        askerId: string,
        replyId: string,
        tell?: (replyId: string, keepWaiting?: boolean) => Promise<void>,
        { before, keepWaiting = false }: { before?: string; keepWaiting?: boolean } = {}
    ): Promise<boolean | undefined> {
        const key = keyOf(chat, askerId);
        const turn = this.turns.get(key);
        // What waits now, not what arrives while the store is asked
        const waiting: Arrived[] = [];
        const its = this.waitsFor(replyId);
        for (const entry of this.arrivals.values()) {
            if (keepWaiting || entry.id === before) break;
            if (entry.key === key && its(entry)) waiting.push(entry);
        }
        const settle = async () => {
            const where = await this.running.stop(replyId, askerId);
            if (where === 'here' || where === 'elsewhere') this.takeBack(turn?.running.replyId === replyId ? turn : undefined, waiting);
            return where;
        };
        const settled = settle();
        // The reply may end while the record is asked: its waiting lines stay put until the answer is known
        if (turn?.running.replyId === replyId) turn.hold(settled);
        const where = await settled;
        if (where === 'unknown') return undefined;
        if (where === 'nothing') return false;
        if (where === 'elsewhere') await (keepWaiting ? tell?.(replyId, true) : tell?.(replyId));
        return true;
    }

    private takeBack(turn: Turn | undefined, waiting: Arrived[]): void {
        for (const entry of waiting) entry.removed = true;
        turn?.dropLater(new Set(waiting.map((entry) => entry.id)));
    }

    /** Another bot server marked a reply stopped and says so. What waited behind it here goes too, unless it was only changed. */
    stoppedElsewhere(replyId: string, keepWaiting = false): void {
        this.running.stoppedElsewhere(replyId);
        if (keepWaiting) return;
        const turn = [...this.turns.values()].find((candidate) => candidate.running.replyId === replyId);
        const its = this.waitsFor(replyId);
        if (turn) this.takeBack(turn, [...this.arrivals.values()].filter((entry) => entry.key === turn.key && its(entry)));
    }

    /** The reply another server is writing for the person who sent a message, and what it answers. */
    private async replyElsewhere(hooks: WeighHooks): Promise<{ replyId?: string; task?: string }> {
        const owner = await hooks.elsewhere?.owner();
        const replyId = owner ? ((await this.records.openReply(owner)) ?? undefined) : undefined;
        return { replyId, task: replyId ? ((await this.records.taskOf(replyId)) ?? undefined) : undefined };
    }

    private seen(replyId: string): void {
        if (this.order.has(replyId)) return;
        this.order.set(replyId, ++this.replies);
        if (this.order.size > REPLIES_KEPT) this.order.delete(this.order.keys().next().value as string);
    }

    /** What a Stop of this reply takes: what waits for it or for one before it, never for one that began later (a repeated Stop). */
    private waitsFor(replyId: string): (entry: Arrived) => boolean {
        const upTo = this.order.get(replyId);
        return (entry) => upTo === undefined || entry.replyId === undefined || (this.order.get(entry.replyId) ?? 0) <= upTo;
    }

    /**
     * Whether this message asks for nothing more at its turn: answered with another's reply, answered at once, or deleted. Its
     * verdict is left for `verdictFor`. A stop is still a request, so what waits for the person closes with it.
     */
    async asksNothing(id: string): Promise<boolean> {
        const entry = this.arrivals.get(id);
        if (!entry) return false;
        const verdict = await entry.verdict;
        return !!entry.removed || !!entry.answered || (verdict.take === 'done' && !entry.unsaid && entry.action !== 'cancel');
    }

    /** A message's own turn has come. Undefined when it was never weighed. */
    async verdictFor(id: string): Promise<Verdict | undefined> {
        const entry = this.arrivals.get(id);
        if (!entry) return undefined;
        const verdict = await entry.verdict;
        this.arrivals.delete(id);
        if (entry.removed || entry.answered) return { take: 'done' };
        // A quick answer still to be said was to the words before an edit
        if (entry.unsaid || (verdict.answers && entry.edited !== undefined)) {
            return { take: 'reply', ...(entry.edited === undefined ? {} : { edited: entry.edited }) };
        }
        return entry.edited === undefined ? verdict : { ...verdict, edited: entry.edited };
    }

    /**
     * The typed messages that waited behind this one, to be answered with it, in the order they came. It stops at the first that
     * can't share an answer (a file, a tap). `settled` says whether that answer got out: if not, each is answered at its own turn.
     */
    async waitingWith(id: string, chat: string, askerId: string): Promise<{ words: string[]; leads: string[] }> {
        const key = keyOf(chat, askerId);
        const words: string[] = [];
        const leads: string[] = [];
        for (const entry of [...this.arrivals.values()]) {
            if (entry.key !== key || entry.id === id || entry.together) continue;
            const verdict = await entry.verdict;
            if (entry.removed || verdict.take === 'done') continue;
            if (!entry.plain) break;
            entry.together = id;
            words.push(entry.edited ?? entry.words);
            if (verdict.lead) leads.push(verdict.lead);
        }
        return { words, leads };
    }

    settled(id: string, answered: boolean): void {
        for (const entry of this.arrivals.values()) {
            if (entry.together !== id) continue;
            if (answered) entry.answered = true;
            else delete entry.together;
        }
    }

    /** A waiting message was edited, by the person who sent it and in the chat it is in: it is answered as edited. */
    edited(id: string, words: string, chat: string, askerId: string): void {
        const entry = this.arrivals.get(id);
        if (entry && entry.key === keyOf(chat, askerId)) entry.edited = words;
    }

    /** A waiting message was deleted: it is not answered. */
    removed(id: string): void {
        const entry = this.arrivals.get(id);
        if (entry) entry.removed = true;
    }

    /** Another server has this message now: its turn is not here. */
    forget(id: string): void {
        this.arrivals.delete(id);
    }

    private waitingBefore(entry: Arrived): number {
        let count = 0;
        for (const other of this.arrivals.values()) {
            if (other === entry) break;
            if (other.key === entry.key && !other.removed && (other.action === 'queue' || other.action === 'update')) count += 1;
        }
        return count;
    }

    private sweep(now = Date.now()): void {
        for (const [id, entry] of this.arrivals) {
            if (now - entry.at < ARRIVAL_KEPT_MS) return;
            this.arrivals.delete(id);
        }
    }
}
