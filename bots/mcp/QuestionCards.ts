/**
 * QuestionCards: the card a bot shows before a big job when there are real choices (game #1661, mock 5 approved 4 Nov
 * 2026), and what each tap, typed or spoken answer does.
 *
 * Nothing runs when a card is answered: a pick only chooses a direction. The card is kept in this process (a question
 * is not an action Orbit has to arbitrate), the bot's reply ends when it is shown, and the answer comes back to the bot
 * as what the person said, so it carries on with the job. A typed or spoken answer is the same: the card ends as "You
 * answered by typing" or "You answered out loud" and the person's message goes on to the bot as it is.
 *
 * In a bubble the card goes to the person who asked and nobody else; everyone reads one line (the bot needs this
 * person's pick before it does what it was asked), made from the person's name and what the bot said it will do next
 * (#1658, mock 4). After a restart of this process a card on someone's screen ends on its own clock and Review again
 * says the question can't be shown again.
 */
import type { ParsedTap, Tap } from './ApprovalCard';
import { heldTurn, inTurn, privateTurn } from '../client/PrivateTurn';
import { answerText, askLine, buildQuestion, pickedChoices, questionEdit, questionNotice, type QuestionAnswer, type QuestionAsked, type QuestionField } from './QuestionCard';
import { nameForLine } from './NearbyWords';
import type { Asker, CardSurface, NearbySurface } from './ToolApprovals';

const MAX_CARDS = 1000;
/** The card says "No answer" a moment after its time, so the person's own clock is never behind. */
const EXPIRY_GRACE_MS = 1500;

/** What the bot is told when the card is shown: nothing is done yet, the reply ends, the pick comes back as the next message. */
const WAITING_RESULT = {
    status: 'waiting_for_answer',
    message:
        "A card with your question was shown in this chat. Nothing was started. Say in one short line that you need their pick, and nothing else: " +
        'do not start the job, do not ask again and do not call this tool again. Their pick, or what they type instead, comes back as their next message.',
};

/** The same, in a bubble: the line everyone reads is the bot's whole reply, and the choices are for one person only. */
const WAITING_NEARBY_RESULT = {
    status: 'waiting_for_answer',
    message:
        'A card with your question was shown to the person alone, and the chat was told in one line. Nothing was started. ' +
        'Write nothing more: other people can read this chat and the choices are private. Do not call this tool again. Their pick comes back as their next message.',
};

const NO_CARD_RESULT = { error: 'The question card could not be shown, so nothing was asked. Ask in one short sentence in words instead.' };

/** What the bot goes on with after a tap: the pick, as the person's own words. */
export interface QuestionPicked {
    botId: string;
    roomId: string;
    person: Asker;
    nearby: boolean;
    text: string;
    /** Asked while alone (see Alone): what the bot makes of the pick is for this person alone. */
    alone?: Alone;
}

/** How a card came to be its person's alone (see PrivateTurn): true, asked in a held turn; 'typed', by a line typed while alone with the bot. */
export type Alone = true | 'typed';

export interface QuestionDeps {
    /** A direct message's room: the notice carries the card. */
    cards: CardSurface;
    /** A bubble: the card goes to the person alone. Without it a question in a bubble is not asked. */
    nearby?: NearbySurface;
    /** How long a card waits, in minutes (the bot's own setting). */
    waitMinutes(botId: string): Promise<number>;
    /** The person picked: the bot carries on. False when the bot could not take it on (the person left the bubble): the card waits again. Never throws. */
    picked(picked: QuestionPicked): Promise<boolean | void>;
    /** Whether a direct message's room is still only the Brick's and the person's, by what the Brick was last told. Asked right before a card that holds the person's own file material goes in (`onlyWhileAlone`). */
    onlyTheirs?: (botId: string, roomId: string) => boolean;
    now?: () => number;
}

export interface AskInput {
    botId: string;
    roomId: string;
    person: Asker;
    asked: QuestionAsked;
    /** The card names things from the person's own files: it is shown only while the chat is still only theirs and the Brick's, checked right before it goes. */
    onlyWhileAlone?: boolean;
    /** A card of a direct message that only an answer of its own ends (see CardKept). */
    keep?: CardKept;
}

/**
 * A card that asks for a yes before something is made (mcp/MakeAsks): what they type or say does not end it, it stands beside
 * other question cards, and its pick goes to the asker instead of to the bot. It cannot be given more time or asked again.
 */
export interface CardKept {
    /** How long it waits. */
    life: number;
    picked(choiceId: string, person: Asker): void;
    /** Closed by them, or its time ran out. */
    closed(): void;
}

export type Asked =
    | { kind: 'waiting'; result: Record<string, unknown>; line?: string; id?: string }
    | { kind: 'failed'; result: Record<string, unknown> };

interface Card {
    botId: string;
    roomId: string;
    person: Asker;
    nearby: boolean;
    asked: QuestionAsked;
    revision: number;
    expiresAt: number;
    waitMinutes: number;
    /** Not answered, closed or run out. */
    waiting: boolean;
    /** When the card was on the person's screen: only what they write or say after that answers it. */
    shownAt?: number;
    eventId?: string;
    /** The card names the person's own file material: every send of it, the first and each later change, is held to the room still being only theirs. */
    onlyWhileAlone?: boolean;
    /** See QuestionPicked.alone. */
    alone?: Alone;
    answer?: QuestionAnswer;
    timer?: ReturnType<typeof setTimeout>;
    keep?: CardKept;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class QuestionCards {
    private readonly cards = new Map<string, Card>();
    private counter = 0;
    /** Questions being shown right now, so a second one asked at the same moment is not a second card. */
    private readonly showing = new Set<string>();
    /** Of those, the ones a private turn asked for: their card is that person's alone. */
    private readonly showingAlone = new Map<string, Alone>();
    private readonly now: () => number;

    constructor(private readonly deps: QuestionDeps) {
        this.now = deps.now ?? Date.now;
    }

    /** Whether this id is the id of a question card, one this process may no longer hold (it restarted, or the card was dropped). */
    static isQuestionId(id: string): boolean {
        return id.startsWith('q-');
    }

    /** Whether this id is a question card this process holds. */
    owns(id: string): boolean {
        return this.cards.has(id);
    }

    /* ------------------------------------ the card ------------------------------------ */

    /** Shows the card. Never throws. */
    async ask(input: AskInput): Promise<Asked> {
        const { botId, roomId, person, asked } = input;
        const nearby = person.playerId !== undefined;
        if (nearby && !this.deps.nearby) return { kind: 'failed', result: NO_CARD_RESULT };
        const turn = privateTurn();
        const alone: Alone | undefined = !nearby || turn?.playerId !== person.playerId ? undefined : heldTurn() ? true : 'typed';
        // One question card at a time for a person in a chat: the same question again is that card, a different one waits for it
        const open = input.keep ? undefined : this.waitingOf(botId, roomId, person, nearby).find((card) => !card.keep);
        // Asked again while alone: what comes of the card is theirs alone from now on
        if (open && alone && open.alone !== true) open.alone = alone;
        if (open) return { kind: 'waiting', result: nearby ? WAITING_NEARBY_RESULT : WAITING_RESULT };
        // Two questions asked in the same round (parallel tool calls) are one card: the second finds the first still being shown
        const asking = JSON.stringify([botId, roomId, person.uuid, nearby]);
        if (alone && this.showingAlone.get(asking) !== true) this.showingAlone.set(asking, alone);
        if (!input.keep && this.showing.has(asking)) return { kind: 'waiting', result: nearby ? WAITING_NEARBY_RESULT : WAITING_RESULT };
        this.showing.add(asking);
        try {
            const waitMinutes = input.keep ? Math.round(input.keep.life / 60_000) : Math.max(1, (await this.deps.waitMinutes(botId)) || 10);
            const id = `q-${this.now().toString(36)}-${(this.counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const card: Card = { botId, roomId, person, nearby, asked, revision: 1, expiresAt: this.now() + waitMinutes * 60_000, waitMinutes, waiting: true, ...(input.onlyWhileAlone && !nearby ? { onlyWhileAlone: true } : {}), ...(input.keep ? { keep: input.keep } : {}) };
            try {
                // Checked right before the card goes (nothing is awaited between): someone who joined while the Brick worked must never read what the card names
                if (input.onlyWhileAlone && !nearby && !this.deps.onlyTheirs?.(botId, roomId)) return { kind: 'failed', result: { error: 'Someone else is in this chat now, so no card was shown. Say nothing of the files.' } };
                card.eventId = await this.send(id, card, false);
                card.shownAt = this.now();
            } catch (error) {
                console.warn('[QuestionCards] Could not show the question card:', errorText(error));
                return { kind: 'failed', result: NO_CARD_RESULT };
            }
            card.alone = this.showingAlone.get(asking);
            this.keep(id, card);
            this.schedule(id, card);
            if (!nearby) return { kind: 'waiting', result: WAITING_RESULT, id };
            return { kind: 'waiting', result: WAITING_NEARBY_RESULT, line: askLine(nameForLine(person.name), asked.before) };
        } catch (error) {
            console.warn('[QuestionCards] Could not ask:', errorText(error));
            return { kind: 'failed', result: NO_CARD_RESULT };
        } finally {
            this.showing.delete(asking);
            this.showingAlone.delete(asking);
        }
    }

    private fieldOf(id: string, card: Card, answer?: QuestionAnswer): QuestionField {
        return buildQuestion({ ...card.asked, id, revision: card.revision, expiresAt: card.expiresAt, waitMinutes: card.waitMinutes }, this.now(), answer);
    }

    /** Shows the card as it stands, or as it ended: in a direct message the notice (edited in place), in a bubble to the person alone. */
    private async send(id: string, card: Card, edit: boolean): Promise<string> {
        // Checked right before each send (nothing is awaited between): a card that names the person's files never goes, or changes, once someone else is in the chat
        if (card.onlyWhileAlone && !card.nearby && !this.deps.onlyTheirs?.(card.botId, card.roomId)) throw new Error('Someone else is in the chat: a card that names the person\'s files is not sent');
        const field = this.fieldOf(id, card, card.answer);
        if (card.nearby) {
            if (!this.deps.nearby) throw new Error('Nearby cards are not set up');
            await this.deps.nearby.card(card.botId, card.roomId, card.person, field);
            return id;
        }
        return this.deps.cards.send(card.botId, card.roomId, edit && card.eventId ? questionEdit(card.eventId, field) : questionNotice(field));
    }

    private async redraw(id: string, card: Card): Promise<void> {
        try {
            if (card.eventId) await this.send(id, card, true);
            else card.eventId = await this.send(id, card, false);
        } catch (error) {
            console.warn(`[QuestionCards] Could not update the card ${id}:`, errorText(error));
        }
    }

    private keep(id: string, card: Card): void {
        this.cards.delete(id);
        this.cards.set(id, card);
        while (this.cards.size > MAX_CARDS) {
            const oldest = this.cards.keys().next().value;
            if (oldest === undefined) break;
            const gone = this.cards.get(oldest);
            clearTimeout(gone?.timer);
            this.cards.delete(oldest);
        }
    }

    private waitingOf(botId: string, roomId: string, person: Asker, nearby: boolean): Card[] {
        return [...this.cards.values()].filter(
            (card) => card.waiting && card.nearby === nearby && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid && card.expiresAt > this.now()
        );
    }

    /* ------------------------------------- the clock ------------------------------------- */

    private schedule(id: string, card: Card): void {
        clearTimeout(card.timer);
        const wait = card.expiresAt - this.now() + EXPIRY_GRACE_MS;
        const timer = setTimeout(() => void this.expire(id, card), Math.min(Math.max(wait, 1000), 2 ** 31 - 1));
        timer.unref?.();
        card.timer = timer;
    }

    private async expire(id: string, card: Card): Promise<void> {
        if (!card.waiting || card.expiresAt > this.now()) return;
        card.waiting = false;
        card.answer = { expired: true };
        card.revision += 1;
        card.keep?.closed();
        if (!card.nearby) return this.redraw(id, card);
        // The timer still carries the turn the card was asked in, and its person may have reloaded since: the reader is whoever has
        // their uuid there now, in a turn that lets it reach nobody else. Not there: it comes back ended when they do (personBack)
        const playerId = this.deps.nearby?.playerNow ? this.deps.nearby.playerNow(card.botId, card.roomId, card.person) : card.person.playerId;
        if (playerId === undefined) return;
        card.person = { ...card.person, playerId };
        const theirs = { playerId, spaceName: card.roomId, who: card.person.uuid, ...(card.alone === true ? {} : { typed: true as const }) };
        await inTurn(theirs, () => this.redraw(id, card));
    }

    /* -------------------------------------- taps -------------------------------------- */

    /**
     * One tap from the person. True when the card is a question card, whether or not the tap counted: a tap on someone
     * else's card or another chat's does nothing. Never throws.
     */
    async handleTap(botId: string, roomId: string, person: Asker, tap: ParsedTap): Promise<boolean> {
        const id = tap.ask;
        const card = this.cards.get(id);
        if (!card) return false;
        if (card.botId !== botId || card.roomId !== roomId || card.person.uuid !== person.uuid) return true;
        try {
            // Who tapped, as the chat knows them: what the bot says next goes to them
            card.person = { ...card.person, ...person };
            const action: Tap = tap.tap;
            // A tap on a card as it was before it changed: the card is drawn again as it is now, and the tap does not count
            if (tap.revision !== card.revision) {
                await this.redraw(id, card);
                return true;
            }
            switch (action.action) {
                case 'pick':
                    await this.pick(id, card, action.choices);
                    break;
                case 'close':
                    if (!card.waiting) break;
                    card.waiting = false;
                    clearTimeout(card.timer);
                    card.answer = { closed: true };
                    card.revision += 1;
                    card.keep?.closed();
                    await this.redraw(id, card);
                    break;
                case 'moreTime':
                    if (!card.waiting || card.keep) break;
                    card.expiresAt = this.now() + card.waitMinutes * 60_000;
                    card.revision += 1;
                    this.schedule(id, card);
                    await this.redraw(id, card);
                    break;
                case 'reviewAgain':
                    // What it asked about is gone: the tap is answered as for any question no longer open (ToolApprovals)
                    if (card.keep && !card.waiting) {
                        this.cards.delete(id);
                        return false;
                    }
                    // Only a card that ended without an answer asks again: a pick, or a typed answer, was answered
                    if (card.waiting || !(card.answer?.expired || card.answer?.closed)) break;
                    if (this.waitingOf(botId, roomId, person, card.nearby).length > 0) break;
                    card.waiting = true;
                    card.answer = undefined;
                    card.expiresAt = this.now() + card.waitMinutes * 60_000;
                    card.revision += 1;
                    this.schedule(id, card);
                    await this.redraw(id, card);
                    break;
                default:
                    break;
            }
            return true;
        } catch (error) {
            console.warn(`[QuestionCards] Could not take the tap on ${id}:`, errorText(error));
            return true;
        }
    }

    private async pick(id: string, card: Card, ids: string[]): Promise<void> {
        if (!card.waiting || card.expiresAt <= this.now()) return;
        const valid = ids.every((choice) => card.asked.choices.some((c) => c.id === choice));
        // One choice unless the question lets more than one tick
        if (!valid || (!card.asked.multiple && ids.length !== 1)) return;
        // Taken before anything is awaited, so two taps at once are one answer
        card.waiting = false;
        clearTimeout(card.timer);
        const field = this.fieldOf(id, card);
        const ours = { picked: pickedChoices(field, ids).map((choice) => choice.id) };
        card.answer = ours;
        card.revision += 1;
        if (card.keep) {
            // Handed on before the card is drawn: the first answer wins, wherever it came from
            card.keep.picked(ids[0], card.person);
            await this.redraw(id, card);
            return;
        }
        await this.redraw(id, card);
        const taken = await this.deps
            .picked({ botId: card.botId, roomId: card.roomId, person: card.person, nearby: card.nearby, text: answerText(field, ids), ...(card.alone ? { alone: card.alone } : {}) })
            .catch((error) => console.warn(`[QuestionCards] Could not take the pick on ${id} on to the bot:`, errorText(error)));
        if (taken !== false) return;
        // The bot never got the pick (the person left the bubble, or chat is closed to them now): the question is still open
        // until its time is up, so a card that says "picked" for an answer nobody heard is not left behind
        // The card was changed meanwhile (the person typed or said something): that is its end now
        if (card.waiting || card.answer !== ours) return;
        if (card.expiresAt <= this.now()) {
            // Its time ran out while the pick was on its way and the bot never got it: it ends as unanswered, never as picked
            card.answer = { expired: true };
            card.revision += 1;
            await this.redraw(id, card);
            return;
        }
        card.waiting = true;
        card.answer = undefined;
        card.revision += 1;
        this.schedule(id, card);
        await this.redraw(id, card);
    }

    /** Ends a waiting card with an answer that did not come from a tap on it. Nothing when it has ended. Never throws. */
    async settle(id: string, answer: QuestionAnswer): Promise<void> {
        const card = this.cards.get(id);
        if (!card?.waiting) return;
        card.waiting = false;
        clearTimeout(card.timer);
        card.answer = answer;
        card.revision += 1;
        await this.redraw(id, card);
    }

    /* ------------------------------- the person writes or speaks ------------------------------- */

    /**
     * The person typed (or said out loud, to a voice bot) something while their card waits: that is their answer, and
     * the card ends as such. Their message goes on to the bot as it is. How many cards ended. Never throws.
     */
    async onPersonMessage(botId: string, roomId: string, person: Asker, how: 'typed' | 'spoken'): Promise<number> {
        const waiting = this.waitingOf(botId, roomId, person, person.playerId !== undefined).filter((card) => !card.keep);
        const ended: Array<[string, Card]> = [];
        for (const card of waiting) {
            const id = [...this.cards.entries()].find(([, held]) => held === card)?.[0];
            if (!id) continue;
            card.waiting = false;
            clearTimeout(card.timer);
            card.answer = how === 'spoken' ? { spoken: true } : { typed: true };
            card.revision += 1;
            ended.push([id, card]);
        }
        for (const [id, card] of ended) await this.redraw(id, card);
        return ended.length;
    }

    /** Whether a question card waiting for this person was shown at or after this time: a line from before it is no answer to it. */
    shownSince(botId: string, roomId: string, person: Asker, at: number): boolean {
        return this.waitingOf(botId, roomId, person, person.playerId !== undefined).some((card) => (card.shownAt ?? 0) >= at);
    }

    /** Whether this person has a question card waiting in this chat: the next thing they say or type answers it. */
    hasWaiting(botId: string, roomId: string, person: Asker): boolean {
        return this.waitingOf(botId, roomId, person, person.playerId !== undefined).some((card) => !card.keep);
    }

    /**
     * The person is in the bubble again (they reloaded, or walked back): their question cards, waiting or ended, come back
     * on their screen. Never throws.
     */
    async personBack(botId: string, roomId: string, person: Asker): Promise<void> {
        for (const [id, card] of this.cards) {
            if (!card.nearby || card.botId !== botId || card.roomId !== roomId || card.person.uuid !== person.uuid) continue;
            try {
                // A card nobody answered in time comes back as it ended
                if (card.waiting && card.expiresAt <= this.now()) {
                    card.waiting = false;
                    card.answer = { expired: true };
                    card.revision += 1;
                }
                card.person = { ...card.person, playerId: person.playerId };
                if (this.deps.nearby) await this.deps.nearby.card(botId, roomId, card.person, this.fieldOf(id, card, card.answer));
            } catch (error) {
                console.warn(`[QuestionCards] Could not show the card ${id} again:`, errorText(error));
            }
        }
    }
}
