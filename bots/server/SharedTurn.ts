/**
 * When things happen in a reply: it starts, a message that arrives meanwhile is checked, it is stopped, others wait, it ends. It
 * never learns which place it is in: the connector says how words are said there.
 *
 * There is one turn for each person in each chat. A message that arrives while their reply is being written is weighed at once by the
 * interruption classifier (game #315), ahead of the reply it may stop or change. The classifier's four outcomes stay as designed:
 * cancel stops the reply and drops what waited, update stops it and is answered next, answer is said right after the reply, queue
 * waits and is answered in order.
 */
import { RunningReplies, type ReplyOwner, type ReplyRecords, type RunningReply } from './ReplyRecords';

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
/**
 * How many messages sent during one reply are read by the classifier. Each read is a paid call that counts toward no reply limit, so a flood must not
 * buy one per message: past this, what arrives waits unread, and the exact words and the Stop button still stop.
 */
export const CHECKS_PER_REPLY = 10;
/** A message taken in that never had its turn here is let go of after this long (the inbox gives up on it after a day). */
const ARRIVAL_KEPT_MS = 24 * 60 * 60 * 1000;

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
     * words are all it gets: both are then remembered. Empty when the message still has its own turn.
     */
    say(words: string, asked: string): Promise<void>;
    /** Only where another server may be writing the reply: whose it would be, and how that server is told of a Stop. */
    elsewhere?: { owner(): Promise<ReplyOwner | null>; tell(replyId: string): Promise<void> };
}

/** What a message that was weighed comes to, at its own turn. */
export interface Verdict {
    /** `done`: nothing more to answer. `reply`: answered now. */
    take: 'done' | 'reply';
    /** Said before its reply: the classifier's words leading into the new answer. */
    lead?: string;
    /** Said now: the reply it was about was on another server, so it could not be said as that one ended. */
    say?: string;
    /** Its words as edited while it waited. */
    edited?: string;
}

interface Arrived {
    id: string;
    key: string;
    at: number;
    words: string;
    plain: boolean;
    action?: MidReplyAction;
    verdict: Promise<Verdict>;
    /** Stopped with the reply, or deleted while it waited. */
    removed?: boolean;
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
    private after: Array<() => Promise<void>> = [];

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
    async later(say: () => Promise<void>): Promise<void> {
        if (this.state !== 'over') {
            this.after.push(say);
            return;
        }
        await say().catch((error: unknown) => warn('Could not say a line', error));
    }

    /** A Stop takes the quick answers that were waiting with it. */
    dropLater(): void {
        this.after = [];
    }

    /** The reply is out, however it went. */
    async end(): Promise<void> {
        if (this.state === 'over') return;
        this.written();
        this.state = 'over';
        this.ended(this);
        for (const say of this.after.splice(0)) await say().catch((error: unknown) => warn('Could not say a line', error));
    }
}

export class SharedTurns {
    private readonly running: RunningReplies;
    private readonly turns = new Map<string, Turn>();
    /** Messages weighed and not yet at their turn, in the order they arrived. */
    private readonly arrivals = new Map<string, Arrived>();
    /** Paid reads used by each reply, newest last. */
    private readonly checks = new Map<string, number>();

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
            const owner = await hooks.elsewhere?.owner();
            replyId = owner ? ((await this.records.openReply(owner)) ?? undefined) : undefined;
            task = replyId ? ((await this.records.taskOf(replyId)) ?? undefined) : undefined;
        }
        // No reply is being written: it is an ordinary message, and nothing is kept of it
        if (replyId === undefined || task === undefined) {
            this.arrivals.delete(entry.id);
            return { take: 'reply' };
        }
        entry.action = 'queue';
        if (words === undefined) return { take: 'reply' };

        const { action, message } = isBareStop(words)
            ? { action: 'cancel' as const, message: '' }
            : this.mayCheck(replyId)
            ? await hooks.classify(task, words).catch(() => ({ action: 'queue' as const, message: '' }))
            : { action: 'queue' as const, message: '' };
        // Stopped with the reply while it was weighed, or deleted
        if (entry.removed) return { take: 'done' };
        entry.action = action;
        const line = message.trim();
        const writing = turn ? turn.writing : (await this.records.taskOf(replyId)) !== null;
        const stop = (keepWaiting = false) => this.stop(arrival.chat, arrival.askerId, replyId, hooks.elsewhere?.tell, { before: entry.id, keepWaiting });
        const said = async (text: string): Promise<Verdict> => {
            if (!turn) return { take: 'done', say: text };
            await turn.later(() => hooks.say(text, words));
            return { take: 'done' };
        };

        switch (action) {
            case 'cancel': {
                const stopped = writing && (await stop());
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
        tell?: (replyId: string) => Promise<void>,
        { before, keepWaiting = false }: { before?: string; keepWaiting?: boolean } = {}
    ): Promise<boolean> {
        const key = keyOf(chat, askerId);
        const turn = this.turns.get(key);
        // What waits now, not what arrives while the store is asked
        const waiting: Arrived[] = [];
        for (const entry of this.arrivals.values()) {
            if (keepWaiting || entry.id === before) break;
            if (entry.key === key) waiting.push(entry);
        }
        const where = await this.running.stop(replyId, askerId);
        if (where === 'nothing') return false;
        for (const entry of waiting) entry.removed = true;
        if (turn?.running.replyId === replyId) turn.dropLater();
        if (where === 'elsewhere') await tell?.(replyId);
        return true;
    }

    /** Another bot server marked a reply stopped and says so. */
    stoppedElsewhere(replyId: string): void {
        this.running.stoppedElsewhere(replyId);
    }

    /** A message's own turn has come. Undefined when it was never weighed. */
    async verdictFor(id: string): Promise<Verdict | undefined> {
        const entry = this.arrivals.get(id);
        if (!entry) return undefined;
        const verdict = await entry.verdict;
        this.arrivals.delete(id);
        if (entry.removed || entry.answered) return { take: 'done' };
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

    /** A waiting message was edited: it is answered as edited. */
    edited(id: string, words: string): void {
        const entry = this.arrivals.get(id);
        if (entry) entry.edited = words;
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

    private mayCheck(replyId: string): boolean {
        const used = this.checks.get(replyId) ?? 0;
        if (used >= CHECKS_PER_REPLY) return false;
        this.checks.set(replyId, used + 1);
        if (this.checks.size > 1_000) this.checks.delete(this.checks.keys().next().value as string);
        return true;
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
