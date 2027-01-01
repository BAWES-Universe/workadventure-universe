/**
 * The questions "shall I make it?" asked of a linked device's owner (ai/MakeAskTool). Each is one card in their chat with the
 * Brick and one question said on the device. A yes can come from the card, from the device's button or said aloud; the first
 * answer wins, and nothing is made twice. Nothing is made here: a yes hands the ask back to whoever took it.
 *
 * Asks are kept in memory alone: a restart forgets them, and so nothing is made from one.
 */
import type { Asker } from './ToolApprovals';
import type { QuestionCards } from './QuestionCards';
import { parseSpokenAnswer } from './SpokenAsk';
import { makeQuestion, type MakeGrant } from '../ai/MakeAskTool';
import { plainWords } from '../ai/ComputerTryAgain';

/**
 * How long a question can be answered. Just under the hour Orbit keeps a device turn for, so that a yes on the card can still be
 * checked against the link the question came from.
 */
export const MAKE_ASK_LIFE_MS = 55 * 60_000;
const MAX_ASKS = 500;

export interface MakeAsk extends MakeGrant {
    id: string;
    botId: string;
    roomId: string;
    person: Asker;
    /** Their first words: what is made is made from these. */
    words: string;
    /** The device that asked (its link): a yes by voice or button counts only there. */
    via: string;
    /** The device turn that asked, as Orbit names it. */
    turnId: string;
    question: string;
    arabic: boolean;
}

/** Where an answer came from: the chat card, the device's buttons, their voice, or their typing. */
export type MakeFrom = 'card' | 'device' | 'spoken' | 'typed';
/** How an ask ended: a yes (someone makes it), or not. */
export type MakeEnd = 'yes' | 'no';

export interface MakeAsksDeps {
    cards: Pick<QuestionCards, 'ask' | 'settle'>;
    spoken: {
        ask(botId: string, roomId: string, person: Asker, ask: { question: string; then: { kind: 'make'; id: string }; arabic: boolean; via: string; verbs: ['make'] }): boolean;
        drop(botId: string, roomId: string, person: Asker): void;
    };
    /** Whether the link and the Brick are still as the asking turn began. Null when it can't be told. */
    live(turnId: string): Promise<boolean | null>;
    /** Their yes on the chat card: make it in their chat. */
    fromCard(ask: MakeAsk, person: Asker): Promise<void>;
    /** Their yes on the card made nothing: the line in their chat that says so. */
    notMade(ask: MakeAsk): Promise<void>;
    /** The waits before asking again whether the link stands, when Orbit can't be asked. */
    askAgainMs?: number[];
    now?: () => number;
}

interface Held {
    ask: MakeAsk;
    cardId: string;
    at: number;
    ended: Set<(end: MakeEnd) => void>;
}

export class MakeAsks {
    private readonly asks = new Map<string, Held>();
    private counter = 0;
    private readonly now: () => number;

    constructor(private readonly deps: MakeAsksDeps) {
        this.now = deps.now ?? Date.now;
    }

    /** Asks: the card in their chat, and the question their voice may answer. Null when it could not be asked. */
    async open(input: Omit<MakeAsk, 'id' | 'question'>): Promise<MakeAsk | null> {
        // One question at a time for a person and a Brick: another thing to make closes the one before
        for (const held of [...this.asks.values()]) {
            if (this.isOf(held, input.botId, input.roomId, input.person.uuid)) this.end(held, 'no', { closed: true });
        }
        const ask: MakeAsk = { ...input, id: `mk-${this.now().toString(36)}-${(this.counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`, question: makeQuestion(input, input.arabic) };
        const held: Held = { ask, cardId: '', at: this.now(), ended: new Set() };
        const asked = await this.deps.cards.ask({
            botId: ask.botId,
            roomId: ask.roomId,
            person: ask.person,
            asked: { question: ask.question, choices: [{ id: 'c1', label: 'Make it' }, { id: 'c2', label: 'No' }], multiple: false },
            keep: {
                life: MAKE_ASK_LIFE_MS,
                picked: (choice, person) => void this.picked(ask.id, choice === 'c1', person),
                closed: () => this.no(ask.id, 'card'),
            },
        });
        if (asked.kind !== 'waiting' || !asked.id) return null;
        held.cardId = asked.id;
        this.asks.set(ask.id, held);
        if (this.asks.size > MAX_ASKS) {
            const oldest = this.asks.values().next().value!;
            this.end(oldest, 'no', { closed: true });
        }
        // Registered after the card is in the chat: a card shown after the question was heard would take the yes away
        if (!this.deps.spoken.ask(ask.botId, ask.roomId, ask.person, { question: ask.question, then: { kind: 'make', id: ask.id }, arabic: ask.arabic, via: ask.via, verbs: ['make'] })) {
            this.end(held, 'no', { closed: true });
            return null;
        }
        return ask;
    }

    /** What was asked, while it can still be answered. */
    get(id: string): MakeAsk | undefined {
        return this.asks.get(id)?.ask;
    }

    /** A yes: the ask, once, to whoever is first. Undefined when it was answered, closed or has run out. */
    yes(id: string, from: MakeFrom): MakeAsk | undefined {
        const held = this.asks.get(id);
        if (!held) return undefined;
        if (this.now() - held.at >= MAKE_ASK_LIFE_MS) {
            this.end(held, 'no', { expired: true });
            return undefined;
        }
        this.end(held, 'yes', { picked: ['c1'] }, from);
        return held.ask;
    }

    /** A no: closed in the chat and on the device. */
    no(id: string, from: MakeFrom): void {
        const held = this.asks.get(id);
        if (held) this.end(held, 'no', from === 'card' || from === 'device' ? { picked: ['c2'] } : from === 'spoken' ? { spoken: true } : { typed: true }, from);
    }

    /** Told once, when this ask is over, however it ended. At once when it already is. Returns what stops the telling. */
    onEnd(id: string, listener: (end: MakeEnd) => void): () => void {
        const held = this.asks.get(id);
        if (!held) {
            listener('no');
            return () => undefined;
        }
        held.ended.add(listener);
        return () => void held.ended.delete(listener);
    }

    /**
     * A line they typed while a card waits. A plain yes or no ends it: the typed line is then answered as it always is, and
     * the card can make nothing more. Any other line leaves the card as it is.
     */
    typed(botId: string, roomId: string, person: string, words: string): void {
        for (const held of [...this.asks.values()]) {
            if (!this.isOf(held, botId, roomId, person)) continue;
            const answer = parseSpokenAnswer(words, false, ['make']);
            const said = plainWords(words).trim().split(' ');
            if (answer === 'yes' || (answer === 'no' && said.length <= 8 && ['no', 'nope', 'nah', 'لا', 'مو'].includes(said[0]))) {
                this.end(held, 'no', { typed: true });
            }
        }
    }

    private isOf(held: Held, botId: string, roomId: string, person: string): boolean {
        return held.ask.botId === botId && held.ask.roomId === roomId && held.ask.person.uuid === person;
    }

    /** Taken out before anyone is told, so a second answer finds nothing. */
    private end(held: Held, end: MakeEnd, card: { picked?: string[]; closed?: true; expired?: true; spoken?: true; typed?: true }, from?: MakeFrom): void {
        if (!this.asks.delete(held.ask.id)) return;
        const { botId, roomId, person } = held.ask;
        void this.deps.cards.settle(held.cardId, card);
        // A spoken answer used the spoken question up itself
        if (from !== 'spoken') this.deps.spoken.drop(botId, roomId, person);
        for (const listener of [...held.ended]) listener(end);
        held.ended.clear();
    }

    private async picked(id: string, yes: boolean, person: Asker): Promise<void> {
        if (!yes) return this.no(id, 'card');
        const ask = this.yes(id, 'card');
        if (!ask) return;
        // Disconnected, or the Brick changed, since it asked, or it can't be told: nothing is made, and their chat says so
        if ((await this.linked(ask.turnId)) === true) {
            try {
                return await this.deps.fromCard(ask, person);
            } catch {
                console.warn('[MakeAsks] Could not make what they said yes to');
            }
        }
        await this.deps.notMade(ask).catch(() => console.warn('[MakeAsks] Could not say that nothing was made'));
    }

    private async linked(turnId: string): Promise<boolean | null> {
        const waits = this.deps.askAgainMs ?? [500, 1500];
        for (let attempt = 0; ; attempt++) {
            const live = await this.deps.live(turnId).catch(() => null);
            if (live !== null || waits[attempt] === undefined) return live;
            await new Promise<void>((resolve) => setTimeout(resolve, waits[attempt]).unref?.());
        }
    }
}
