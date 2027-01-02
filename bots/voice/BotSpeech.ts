/**
 * Decides what a voice bot says out loud, and when (#1665). The bot's text never waits for this: it is written to the
 * chat as it always was, and only the finished, checked words of a reply are handed on to the voice worker.
 *
 * - Only a reply the server has checked is spoken. While a tool round or a "nothing was saved" retry is under way
 *   (`hold`), whatever is finished in between is chat only: it was not checked, and might say "done" before the result exists.
 *   When a reply still carries the "No new version was saved" line, only that line is spoken, never the claim before it.
 * - The same reply is never spoken twice, and a reconnect says nothing: nothing here runs unless a reply is finished.
 * - A person talking wins: a reply that was being written when they started to talk, or finishes while they are talking,
 *   is not spoken (a greeting included). One that is playing is stopped by the worker, and the message is marked.
 * - A greeting is finished before the person's audio has connected: it waits for it (a setting, 15 s by default), and is said once.
 * - With two voice bots in one bubble neither speaks (#1670): what one was saying stops, and replies stay in the chat.
 *   They are marked as said, so when one bot leaves nothing is replayed.
 * - When the bot's voice comes from Orbit (#1746), Orbit is asked just before each spoken turn (`beforeSpeaking`): a bot
 *   that no longer speaks answers in text for that turn, and the reply limits are the bot's own.
 * - A reply written for one person alone (#1993) is said to that person and nobody else: it is handed to the voice with
 *   their name on it, and waits for their audio, not anyone's. Someone who walks up while it plays is sent none of it.
 *   When the voice cannot keep it to them (others would hear it), it is not said, and `onKeptQuiet` says so.
 * - "Read it all" reads the reply before it in full, in parts: each part is one spoken reply, asked for and limited like any
 *   other, and the reading ends when someone talks or stops it. A reply given to everyone is read again to everyone only while
 *   all of them were there for it: with anyone there who was not, it is read to the person who asked and nobody else.
 * - A Brick set to read every answer whole (on its maker's own speaking key) reads each long one in parts the same way, and
 *   goes no further once it is no longer so set. It is read to nobody who came after the reply was given.
 * - While the maker's own key speaks, the parts after the first are not counted again (`SpeechTurn.extra`).
 * - A reading someone asked for ends when they leave the space. What the bot reads by itself goes on for those still there
 *   (nothing is counted for its further parts, and their seconds are not booked to the one who left).
 * - A reading ends when a part of it is stopped before its end, and each part is short enough to be said within the seconds
 *   one reply may take.
 * - A newer answer that is said ends an older reading, so its start never plays between two parts: the rest stays in the
 *   chat, and a further part nobody has heard yet is taken back and given back. A greeting is not an answer and ends nothing.
 */
import { NOTHING_SAVED_LINE } from '../ai/ArtifactTools';
import { isGreetingReply } from '../client/GreetingReply';
import { spokenParts, spokenVersion } from './SpokenText';
import { DEFAULT_REPLY_LIMITS, type ReplyLimits } from './settings';

/** What the voice relay gives this class. */
export interface SpeechVoice {
    /** `onlyFor`: the one person the reply is for. Their audio alone carries it, or it is not said (false). */
    say(spaceName: string, segmentId: string, text: string, maxMs?: number, onlyFor?: string): boolean;
    /** The reply just said is for this player: who they are is kept for the books, in case they have gone when its last report comes. */
    noteRecipient?(player: number): void;
    /** Whether someone's audio is connected so the bot is heard. With `onlyFor`: whether that person's is. */
    hasAudience(spaceName: string, onlyFor?: string): boolean;
    /** Whether a reply for this person alone would be heard by others if it were said now, so it must not be. */
    sharedWith?(spaceName: string, onlyFor: string): boolean;
    /** The players in the space now: who was there to see a reply when it was given (see "read it all"). */
    peopleIn?(spaceName: string): number[];
    /** A player's id in the space, for audio that is theirs alone; undefined when they are not there. */
    personIn?(spaceName: string, player: number): string | undefined;
    someoneSpeaking(spaceName: string): boolean;
    lastSpokenToAt(spaceName: string): number;
    /** Another voice bot is in this space: nothing is said out loud (#1670). */
    crowded?(spaceName: string): boolean;
    /** Takes back a reply's audio: what is playing stops, what is queued is dropped. */
    retract?(spaceName: string, segmentId: string): void;
    /**
     * Only for a bot whose voice Orbit decides: asked just before a reply is said. `text`: the bot does not speak now, so
     * this reply stays in the chat. `wait`: the bubble's audio is being set up again for new settings, so the reply
     * waits for it like a greeting. `speak`: say it, with these limits (the bot's own, when Orbit has them).
     */
    beforeSpeaking?(spaceName: string, turn: SpeechTurn): Promise<TurnDecision>;
    /**
     * This reply will not be spoken after all (talked over, nobody to hear it, never played). Whatever was counted for it
     * is given back. Never throws and never waits: a reply that is not spoken must not depend on it.
     */
    unspoken?(spaceName: string, turn: SpeechTurn): void;
}

/** The reply about to be said: its id (a retry or a reconnect asks again under the same one) and the person it is for, when known. */
export interface SpeechTurn {
    turnId: string;
    playerId?: number;
    /** A further part of a reply being read in full. */
    extra?: boolean;
}

export interface TurnDecision {
    action: 'speak' | 'text' | 'wait';
    limits?: Partial<Pick<ReplyLimits, 'maxChars' | 'maxSeconds'>>;
    /** The bot reads every answer whole: its maker chose so and pays for the speaking. */
    whole?: boolean;
}

/** `checking`: Orbit is being asked (see `beforeSpeaking`); what comes of it is not known yet. */
export type SpeechOutcome = 'spoken' | 'waiting' | 'held' | 'again' | 'overtaken' | 'unsaid' | 'checking';

const MAX_REMEMBERED = 200;

/** A reply as it was finished, kept so that "read it all" can read it. */
interface Finished {
    reply: string;
    onlyFor?: string;
    /** For a reply given to everyone: who was in the space then. Someone who came later is not read it. */
    present?: ReadonlySet<number>;
}

/** What is left of a reply being read in full: the next part, and when the reading started (talking since then ends it). */
interface Reading {
    parts: string[];
    next: number;
    since: number;
    onlyFor?: string;
    /** Nobody asked: the bot reads every answer whole. It ends when the bot no longer does. */
    unasked?: true;
    /** For such a reading of a reply given to everyone: who was there when it was given. */
    present?: ReadonlySet<number>;
}

interface Segment {
    spaceName: string;
    responseId: string;
    /** What this part was asked and counted as: a later part of a reading is its own spoken reply. */
    turnId: string;
    heard: boolean;
    /** The words handed to the voice: said again when someone walks in (see `arrived`). */
    words: string;
    /** The one person this audio is for. What is said about it goes to them alone. */
    onlyFor?: string;
    /** Set while there is more to read after this part. */
    reading?: Reading;
}

interface Waiting {
    responseId: string;
    /** The reply in full: the words are cut from it when it is said, with the limits of that moment. */
    reply: string;
    since: number;
    /** The one person it is for, when it was written for them alone. */
    onlyFor?: string;
}

export class BotSpeech {
    private readonly started = new Map<string, number>();
    private readonly said = new Set<string>();
    private readonly segments = new Map<string, Segment>();
    private whole = false;
    /** Who was in the space when a reply to everyone was finished, by response id. */
    private readonly givenTo = new Map<string, ReadonlySet<number>>();
    /** The last reply finished in each space, and the last for each person: what "read it all" reads. */
    private readonly lastReply = new Map<string, Finished>();
    /** People (by space and player) who asked for it all: their next finished reply is the one before it, in full. */
    private readonly asked = new Set<string>();
    /** Replies to be read in full. */
    private readonly inFull = new Set<string>();
    /** Replies that read an earlier reply given to everyone again, by response id: who was there for that one. */
    private readonly readAgain = new Map<string, ReadonlySet<number>>();
    /** Readings whose next part is being asked for, by response id: stopping one here ends it. */
    private readonly continuing = new Map<string, string>();
    /**
     * Who each reply was for, kept apart from `segments`: a reply stopped or retracted forgets its segment at once, yet the worker still reports the
     * seconds it did play afterwards, and those seconds belong to the person it was for. Only the size cap forgets an entry.
     */
    private readonly players = new Map<string, number>();
    /** Replies whose audio is not over yet, with the space each is in. */
    private readonly unfinished = new Map<string, string>();
    /** The segments people are hearing now (round 8): the reply shows Stop speaking until its audio is over, however it ends. */
    private readonly speakingNow = new Map<string, { spaceName: string; responseId: string; onlyFor?: string }>();
    private readonly held = new Set<string>();
    private readonly waiting = new Map<string, Waiting>();
    /** Replies Orbit is being asked about. They are not said yet, and not said twice meanwhile. */
    private readonly checking = new Set<string>();
    /** The timer that lets go of each waiting reply nobody came to hear. */
    private readonly waitTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private limits: ReplyLimits;
    private seq = 0;

    constructor(
        private readonly voice: SpeechVoice,
        private readonly baseLimits: ReplyLimits = DEFAULT_REPLY_LIMITS,
        private readonly now: () => number = () => performance.now()
    ) {
        this.limits = baseLimits;
    }

    /** A reply began to be written (its first words). */
    begin(responseId: string): void {
        if (!this.started.has(responseId)) remember(this.started, responseId, this.now());
    }

    /** The reply now covers words said after it began (several messages answered together): talking is judged from here. */
    restart(responseId: string): void {
        this.started.delete(responseId);
        this.begin(responseId);
    }

    /** A tool round or a retry is under way for this person's turn: whatever finishes meanwhile is chat only. */
    hold(spaceName: string, playerId: number): void {
        this.held.add(`${spaceName}\n${playerId}`);
    }

    /** The reply of this person's turn has been checked; what finishes next may be spoken. */
    release(spaceName: string, playerId: number): void {
        this.held.delete(`${spaceName}\n${playerId}`);
    }

    /** This person asked to have it all read (the bot's own judgement): the reply that answers them reads the one before it in full. */
    readItAll(spaceName: string, playerId: number): void {
        remember(this.asked, `${spaceName}\n${playerId}`);
    }

    /** Whether the person this reply is for asked to have it all read: it is then finished here even with no words of its own. */
    wantsAll(spaceName: string, responseId: string): boolean {
        const person = playerOf(responseId);
        return person !== undefined && this.asked.has(`${spaceName}\n${person}`);
    }

    /** Whoever waits to know what became of a reply (see `outcome`). */
    private readonly outcomes = new Map<string, (spoken: boolean) => void>();

    /**
     * Answers once it is known whether this reply is said out loud: true when its words went to the voice. Asked before
     * the reply is finished (`final`).
     */
    outcome(responseId: string): Promise<boolean> {
        return new Promise((resolve) => this.outcomes.set(responseId, resolve));
    }

    /** For a reply that was asked about and never reached `final`: nothing will say it. */
    settleUnsent(responseId: string): void {
        const parked = [...this.waiting.values()].some((waiting) => waiting.responseId === responseId);
        if (!parked && !this.checking.has(responseId)) this.settle(responseId, false);
    }

    /** Who waits to know that these words of a reply were played whole. */
    private readonly wholes = new Map<string, { words: string; resolve: (whole: boolean) => void }>();

    /**
     * Answers true once a segment of this reply that holds `words` has been played whole; false when it is cut off or given
     * up. A reply that is never said leaves it unanswered. Asked before the reply is finished (`final`).
     */
    heardWhole(responseId: string, words: string): Promise<boolean> {
        return new Promise((resolve) => {
            this.wholes.set(responseId, { words, resolve });
            for (const oldest of this.wholes.keys()) {
                if (this.wholes.size <= 100) break;
                this.wholes.delete(oldest);
            }
        });
    }

    private heardOut(responseId: string, whole: boolean): void {
        this.wholes.get(responseId)?.resolve(whole);
        this.wholes.delete(responseId);
    }

    private settle(responseId: string, spoken: boolean): void {
        if (!spoken) this.heardOut(responseId, false);
        const resolve = this.outcomes.get(responseId);
        this.outcomes.delete(responseId);
        resolve?.(spoken);
    }

    /** A reply is finished and in the chat in full. `onlyFor`: the one person it was written for, when they were alone with the bot. */
    final(spaceName: string, responseId: string, reply: string, onlyFor?: string): SpeechOutcome {
        const person = playerOf(responseId);
        let words = reply;
        let only = onlyFor;
        if (person !== undefined && !this.held.has(`${spaceName}\n${person}`)) {
            const earlier = this.asked.delete(`${spaceName}\n${person}`) ? this.earlierReply(spaceName, person) : undefined;
            if (earlier) {
                words = earlier.reply;
                // What was written for one person alone stays for them alone
                only = earlier.onlyFor ?? onlyFor;
                remember(this.inFull, responseId);
                if (earlier.present && only === undefined) remember(this.readAgain, responseId, earlier.present);
            } else if (!this.said.has(responseId)) {
                const finished: Finished =
                    onlyFor !== undefined ? { reply, onlyFor } : { reply, present: new Set([person, ...(this.voice.peopleIn?.(spaceName) ?? [])]) };
                if (onlyFor === undefined) remember(this.lastReply, spaceName, finished);
                remember(this.lastReply, `${spaceName}\n${person}`, finished);
            }
        }
        if (only === undefined && !this.givenTo.has(responseId)) {
            remember(this.givenTo, responseId, new Set([...(person !== undefined ? [person] : []), ...(this.voice.peopleIn?.(spaceName) ?? [])]));
        }
        const outcome = this.finish(spaceName, responseId, words, only);
        // 'checking' and 'waiting' are settled later: when it is said, or given up
        if (outcome !== 'checking' && outcome !== 'waiting') this.settle(responseId, outcome === 'spoken');
        return outcome;
    }

    private finish(spaceName: string, responseId: string, reply: string, onlyFor?: string): SpeechOutcome {
        const at = this.started.get(responseId) ?? this.now();
        this.started.delete(responseId);
        if (this.said.has(responseId) || this.checking.has(responseId)) return 'again';
        // Another voice bot is here: this reply stays in the chat, and is not said later either
        if (this.voice.crowded?.(spaceName)) {
            remember(this.said, responseId);
            return 'unsaid';
        }
        const person = playerOf(responseId);
        if (person !== undefined && this.held.has(`${spaceName}\n${person}`)) return 'held';
        const words = this.wordsFor(reply);
        if (!words) return 'unsaid';
        // Someone is talking, or started to while this was being written: their turn wins and this is not said
        if (this.voice.someoneSpeaking(spaceName) || this.voice.lastSpokenToAt(spaceName) > at) {
            remember(this.said, responseId);
            return 'overtaken';
        }
        if (!(onlyFor === undefined ? this.voice.hasAudience(spaceName) : this.voice.hasAudience(spaceName, onlyFor))) {
            this.park(spaceName, { responseId, reply, since: this.now(), ...(onlyFor !== undefined ? { onlyFor } : {}) });
            return 'waiting';
        }
        return this.speak(spaceName, responseId, reply, onlyFor);
    }

    /** What "read it all" from this person reads: the last thing said to everyone here that they were here for, else their own last reply. */
    private earlierReply(spaceName: string, person: number): Finished | undefined {
        const own = this.lastReply.get(`${spaceName}\n${person}`);
        // Their own reply that was written for them alone is what they mean; otherwise the last one everyone got
        if (own?.onlyFor !== undefined) return own;
        const everyone = this.lastReply.get(spaceName);
        return everyone?.present?.has(person) ? everyone : own;
    }

    /** Someone's audio has just connected in this bubble: a reply that was waiting for it is said now, once. */
    audience(spaceName: string): void {
        // A reply for one person alone waits for that person's audio: someone else's is not what it waits for
        const parked = this.waiting.get(spaceName);
        if (parked?.onlyFor !== undefined && !this.voice.hasAudience(spaceName, parked.onlyFor)) return;
        const waiting = this.unpark(spaceName);
        if (!waiting) return;
        if (this.said.has(waiting.responseId)) return;
        if (this.now() - waiting.since > this.limits.greetingWaitSeconds * 1000) {
            this.giveUp(spaceName, waiting.responseId);
            return;
        }
        if (this.voice.someoneSpeaking(spaceName)) {
            remember(this.said, waiting.responseId);
            this.giveUp(spaceName, waiting.responseId);
            return;
        }
        this.speak(spaceName, waiting.responseId, waiting.reply, waiting.onlyFor);
    }

    /**
     * A reply written for one person alone was not said out loud, because others would have heard it (#1993). It is in
     * that person's chat in full.
     */
    onKeptQuiet?: (spaceName: string, responseId: string) => void;

    /** Called when the audio of a reply for this person is over, however it ended (#1220: their follow-up window starts then). */
    onOver?: (spaceName: string, personId: number) => void;
    /** A reply began to be heard (true), or its audio is over (false), however it ended (round 8). Never twice the same way for a segment. */
    onSpeaking?: (spaceName: string, responseId: string, speaking: boolean, onlyFor?: string) => void;

    /** The person (their player id) the reply that was said as this segment was for, when it is still remembered. */
    playerOfSegment(segmentId: string): number | undefined {
        return this.players.get(segmentId);
    }

    /** Whether a reply for this person is being played now. */
    isSpeakingTo(personId: number): boolean {
        for (const segmentId of this.unfinished.keys()) {
            const segment = this.segments.get(segmentId);
            if (segment && playerOf(segment.responseId) === personId) return true;
        }
        return false;
    }

    /**
     * The audio of a reply is over, however it ended. `stopped`: it was stopped before its end, so nothing more of it is read.
     * `whole`: all of it was played, with nothing cutting it off.
     */
    played(segmentId: string, stopped = false, whole = false): void {
        const wasOn = this.unfinished.delete(segmentId);
        this.quiet(segmentId);
        const segment = this.segments.get(segmentId);
        const awaited = segment && this.wholes.get(segment.responseId);
        if (awaited && segment.words.includes(awaited.words)) this.heardOut(segment.responseId, whole && segment.heard);
        // More of it to read: the follow-up window waits for the end of the reading
        if (wasOn && segment?.heard && segment.reading && !stopped) {
            this.readOn(segment.spaceName, segment.responseId, segment.reading);
            return;
        }
        const person = segment ? playerOf(segment.responseId) : undefined;
        if (segment && person !== undefined) this.onOver?.(segment.spaceName, person);
    }

    /**
     * This person left the space. A reading they asked for ends here: what is being said of it stops, and nothing more is
     * said or counted. What the bot reads by itself is looked at again before each part (see `orphaned`).
     */
    left(spaceName: string, player: number): void {
        const theirs = (responseId: string): boolean => this.inFull.has(responseId) && playerOf(responseId) === player;
        const asked = new Set<string>();
        for (const [responseId, space] of this.continuing) if (space === spaceName && theirs(responseId)) asked.add(responseId);
        for (const [segmentId, space] of this.unfinished) {
            const segment = this.segments.get(segmentId);
            if (space === spaceName && segment && theirs(segment.responseId)) asked.add(segment.responseId);
        }
        for (const responseId of asked) this.stopReply(spaceName, responseId);
    }

    /** Whether the person this reply is for is known to be gone from the space. */
    private gone(spaceName: string, responseId: string): boolean {
        const person = playerOf(responseId);
        return !!person && !!this.voice.personIn && this.voice.personIn(spaceName, person) === undefined;
    }

    /** A reading with nobody left to read it to: they asked for it and left, or it was theirs alone, or nobody is here. */
    private orphaned(spaceName: string, responseId: string, reading: Reading): boolean {
        if (!this.gone(spaceName, responseId)) return false;
        return !reading.unasked || reading.onlyFor !== undefined || (this.voice.peopleIn?.(spaceName) ?? []).length === 0;
    }

    /** A second voice bot arrived in this space: what was waiting is dropped, and what is playing or queued stops. */
    crowded(spaceName: string): void {
        this.endReadings(spaceName);
        const waiting = this.unpark(spaceName);
        if (waiting) {
            remember(this.said, waiting.responseId);
            this.giveUp(spaceName, waiting.responseId);
        }
        for (const [segmentId, space] of [...this.unfinished]) {
            if (space !== spaceName) continue;
            this.unfinished.delete(segmentId);
            this.quiet(segmentId);
            this.voice.retract?.(spaceName, segmentId);
        }
    }

    /**
     * This person told the bot they are done talking with it (#1670): what is playing for them stops, what is queued for
     * them is dropped, and what was waiting for an audience for them is not said later. Nothing here is counted as an
     * answer to them, so their follow-up window does not start again when the audio ends. Others' replies are not touched.
     */
    endFor(spaceName: string, personId: number): void {
        for (const [responseId, space] of this.continuing) if (space === spaceName && playerOf(responseId) === personId) this.continuing.delete(responseId);
        const waiting = this.waiting.get(spaceName);
        if (waiting && playerOf(waiting.responseId) === personId) {
            this.unpark(spaceName);
            remember(this.said, waiting.responseId);
            this.giveUp(spaceName, waiting.responseId);
        }
        for (const [segmentId, space] of [...this.unfinished]) {
            const segment = this.segments.get(segmentId);
            if (space !== spaceName || !segment || playerOf(segment.responseId) !== personId) continue;
            this.unfinished.delete(segmentId);
            this.quiet(segmentId);
            // Forgotten here, so the report that it ended does not count as an answer that opens their window again
            this.segments.delete(segmentId);
            this.voice.retract?.(spaceName, segmentId);
            // Not a moment of it was heard: what was counted for it is given back
            if (!segment.heard) this.giveUp(spaceName, segment.responseId, segment.turnId);
        }
    }

    /** The voice worker cut a segment short because someone spoke: which reply it was, if it is one of ours. */
    stopped(spaceName: string, segmentId: string): string | undefined {
        const segment = this.segments.get(segmentId);
        if (segment?.spaceName !== spaceName) return undefined;
        // Someone spoke over it: nothing more of it is read
        delete segment.reading;
        return segment.responseId;
    }

    /**
     * The voice worker finished a segment without a moment of it being heard (refused, retracted, a provider that
     * failed before any audio, talked over before it began). The person did not get this reply in voice.
     */
    unplayed(spaceName: string, segmentId: string): void {
        const segment = this.segments.get(segmentId);
        if (!segment || segment.spaceName !== spaceName) return;
        this.segments.delete(segmentId);
        this.giveUp(spaceName, segment.responseId, segment.turnId);
    }

    /** Some of this segment has been played to someone: the reply stays counted, whatever happens to the session next. */
    heard(spaceName: string, segmentId: string): void {
        const segment = this.segments.get(segmentId);
        if (!segment || segment.spaceName !== spaceName) return;
        segment.heard = true;
        if (this.unfinished.has(segmentId) && !this.speakingNow.has(segmentId)) {
            const onlyFor = segment.onlyFor;
            this.speakingNow.set(segmentId, { spaceName, responseId: segment.responseId, ...(onlyFor !== undefined ? { onlyFor } : {}) });
            this.onSpeaking?.(spaceName, segment.responseId, true, onlyFor);
        }
    }

    /**
     * Someone in the space tapped Stop speaking on this reply (round 8): what is playing of it stops. True when it was being
     * heard (the reply is then marked as stopped). Nothing else changes: listening, modes and follow-up windows are as they
     * were, and its end opens no window (a tap to stop it is not a reply having been said).
     */
    stopReply(spaceName: string, responseId: string): boolean {
        let stopped = false;
        this.continuing.delete(responseId);
        for (const [segmentId, space] of [...this.unfinished]) {
            const segment = this.segments.get(segmentId);
            if (space !== spaceName || !segment || segment.responseId !== responseId) continue;
            if (this.speakingNow.has(segmentId)) stopped = true;
            this.unfinished.delete(segmentId);
            this.quiet(segmentId);
            // Forgotten here, as when someone says they are done: the report that it ended is not an answer that opens a follow-up window
            this.segments.delete(segmentId);
            this.voice.retract?.(spaceName, segmentId);
            // Not a moment of it was heard: what was counted for it is given back
            if (!segment.heard) this.giveUp(spaceName, segment.responseId, segment.turnId);
        }
        return stopped;
    }

    /**
     * Someone else came into the space while a reply written for one person alone was playing or about to, on a voice that
     * speaks to the whole bubble (#1993): what is playing or queued of it stops. `stopped` when it was being heard,
     * `unsaid` when it had not begun, nothing when none of it was on its way. A reply that is still being written, or
     * waits for its person's audio, is decided when it is said (see `say`).
     */
    hush(spaceName: string, responseId: string): 'stopped' | 'unsaid' | undefined {
        let pending = false;
        for (const [segmentId, space] of this.unfinished) {
            if (space === spaceName && this.segments.get(segmentId)?.responseId === responseId) pending = true;
        }
        if (this.stopReply(spaceName, responseId)) return 'stopped';
        return pending ? 'unsaid' : undefined;
    }

    /** This segment's audio is over for the people in the space: its reply stops showing Stop speaking. */
    private quiet(segmentId: string): void {
        const speaking = this.speakingNow.get(segmentId);
        if (!speaking) return;
        this.speakingNow.delete(segmentId);
        this.onSpeaking?.(speaking.spaceName, speaking.responseId, false, speaking.onlyFor);
    }

    /**
     * A bubble's audio session ended (the person left, the voice was opened again, the worker went away): a reply that was
     * sent to it and never began to play will not play now, and its final report may never come. Those are given back.
     */
    sessionEnded(spaceName: string): void {
        this.endReadings(spaceName);
        // What was already playing has no one to report its end now: it is not "being played" any more (#1220)
        for (const [segmentId, space] of [...this.unfinished]) {
            if (space !== spaceName) continue;
            this.unfinished.delete(segmentId);
            this.quiet(segmentId);
        }
        for (const [segmentId, segment] of [...this.segments]) {
            if (segment.spaceName !== spaceName || segment.heard) continue;
            this.segments.delete(segmentId);
            this.giveUp(spaceName, segment.responseId, segment.turnId);
        }
    }

    spaceLeft(spaceName: string): void {
        this.endReadings(spaceName);
        const waiting = this.unpark(spaceName);
        if (waiting) this.giveUp(spaceName, waiting.responseId);
        for (const [segmentId, space] of [...this.unfinished]) {
            if (space !== spaceName) continue;
            this.unfinished.delete(segmentId);
            this.quiet(segmentId);
        }
        for (const key of this.held) if (key.startsWith(`${spaceName}\n`)) this.held.delete(key);
        // Nothing said in this bubble is read out in a later one
        this.lastReply.delete(spaceName);
        for (const key of this.lastReply.keys()) if (key.startsWith(`${spaceName}\n`)) this.lastReply.delete(key);
        for (const key of this.asked) if (key.startsWith(`${spaceName}\n`)) this.asked.delete(key);
    }

    /** The bot is going away: whatever was waiting for someone to hear it will not be said. */
    shutdown(): void {
        for (const spaceName of [...this.waiting.keys()]) this.spaceLeft(spaceName);
    }

    /** A reply waits for someone's audio. One it replaces, or one nobody comes for, is let go. */
    private park(spaceName: string, waiting: Waiting): void {
        const displaced = this.unpark(spaceName);
        if (displaced && displaced.responseId !== waiting.responseId) this.giveUp(spaceName, displaced.responseId);
        this.waiting.set(spaceName, waiting);
        const timer = setTimeout(() => {
            if (this.waiting.get(spaceName)?.responseId !== waiting.responseId) return;
            this.waiting.delete(spaceName);
            this.waitTimers.delete(spaceName);
            this.giveUp(spaceName, waiting.responseId);
        }, this.limits.greetingWaitSeconds * 1000);
        timer.unref?.();
        this.waitTimers.set(spaceName, timer);
    }

    private unpark(spaceName: string): Waiting | undefined {
        const waiting = this.waiting.get(spaceName);
        this.waiting.delete(spaceName);
        const timer = this.waitTimers.get(spaceName);
        if (timer) clearTimeout(timer);
        this.waitTimers.delete(spaceName);
        return waiting;
    }

    /** This reply will not be spoken: what was counted for it is given back. A failure there never reaches the reply. */
    private giveUp(spaceName: string, responseId: string, turnId: string = responseId): void {
        this.settle(responseId, false);
        try {
            this.voice.unspoken?.(spaceName, { turnId, playerId: playerOf(responseId) });
        } catch {
            // Giving it back is best effort
        }
    }

    private wordsFor(reply: string): string {
        // A reply that still carries the "nothing was saved" line said it made something it did not: only the line is true
        if (reply.includes(NOTHING_SAVED_LINE)) return NOTHING_SAVED_LINE;
        return spokenVersion(reply, this.limits.maxChars);
    }

    /** A newer answer is on its way to the voice: what is left of any earlier reading is not said. */
    private endOlderReadings(spaceName: string, newer: string): void {
        // Between two parts: the next one is being asked for, and is given back when the answer comes (see `readOn`)
        for (const [responseId, space] of this.continuing) if (space === spaceName && responseId !== newer) this.continuing.delete(responseId);
        for (const [segmentId, space] of [...this.unfinished]) {
            const segment = this.segments.get(segmentId);
            if (space !== spaceName || !segment || segment.responseId === newer) continue;
            delete segment.reading;
            // What is being heard plays out, and so does the start of a reply. A further part not heard yet is taken back
            if (segment.turnId === segment.responseId || segment.heard) continue;
            this.unfinished.delete(segmentId);
            this.segments.delete(segmentId);
            this.voice.retract?.(spaceName, segmentId);
            this.giveUp(spaceName, segment.responseId, segment.turnId);
            const person = playerOf(segment.responseId);
            if (person !== undefined) this.onOver?.(spaceName, person);
        }
    }

    private endReadings(spaceName: string): void {
        for (const [responseId, space] of this.continuing) if (space === spaceName) this.continuing.delete(responseId);
    }

    /**
     * The next part of a reply being read in full. It is asked for, limited and given back like any other spoken reply; Orbit's
     * side decides whether it counts.
     */
    private readOn(spaceName: string, responseId: string, reading: Reading): void {
        const turn = { turnId: `${responseId}~${reading.next + 1}`, playerId: playerOf(responseId), extra: true };
        // Not even asked for: nothing is counted for someone who has gone
        if (this.orphaned(spaceName, responseId, reading)) {
            if (turn.playerId !== undefined) this.onOver?.(spaceName, turn.playerId);
            return;
        }
        this.continuing.set(responseId, spaceName);
        // From here on it is only for those who were there when it was given (part one was said as any reply is)
        if (reading.present) remember(this.readAgain, responseId, reading.present);
        const go = (decision: TurnDecision): void => {
            const allowed = decision.action === 'speak' && (!reading.unasked || decision.whole === true);
            const wanted =
                this.continuing.delete(responseId) && !this.voice.someoneSpeaking(spaceName) && this.voice.lastSpokenToAt(spaceName) <= reading.since && !this.voice.crowded?.(spaceName);
            // Asked again for each part: someone may have come in since the one before
            const onlyFor = this.hearingOf(spaceName, responseId, reading.onlyFor);
            const heardByNobody = this.orphaned(spaceName, responseId, reading);
            if (allowed && wanted && !heardByNobody && onlyFor !== null && !(onlyFor !== undefined && this.voice.sharedWith?.(spaceName, onlyFor))) {
                this.limits = { ...this.baseLimits, ...decision.limits };
                if (this.send(spaceName, responseId, reading.parts[reading.next], { ...reading, next: reading.next + 1 }, onlyFor, turn.turnId)) return;
            }
            // The rest stays in the chat. What was counted for this part is given back, whatever the answer was: one
            // told to wait, or to stay in text, may have been counted before the bubble changed
            this.voice.unspoken?.(spaceName, turn);
            if (turn.playerId !== undefined) this.onOver?.(spaceName, turn.playerId);
        };
        const ask = this.voice.beforeSpeaking;
        if (!ask) return go({ action: 'speak' });
        ask.call(this.voice, spaceName, turn).then(go, () => go({ action: 'text' }));
    }

    /**
     * Whom a part of this reply is said to now: `onlyFor` as it was written, except that an earlier reply given to
     * everyone is read to the person who asked alone once anyone is here who was not there for it. Null: it cannot be
     * kept to them, so it is not said.
     */
    private hearingOf(spaceName: string, responseId: string, onlyFor: string | undefined): string | undefined | null {
        const were = this.readAgain.get(responseId);
        if (onlyFor !== undefined || !were) return onlyFor;
        if ((this.voice.peopleIn?.(spaceName) ?? []).every((player) => were.has(player))) return undefined;
        return this.askerIn(spaceName, responseId) ?? null;
    }

    private askerIn(spaceName: string, responseId: string): string | undefined {
        const asker = playerOf(responseId);
        return asker === undefined ? undefined : this.voice.personIn?.(spaceName, asker);
    }

    /**
     * Someone came into the space. A part of an earlier reply they were not there for, being said to everyone, stops and
     * starts again for the person who asked alone.
     */
    arrived(spaceName: string, player: number): void {
        for (const [segmentId, space] of [...this.unfinished]) {
            const segment = this.segments.get(segmentId);
            if (space !== spaceName || !segment || segment.onlyFor !== undefined) continue;
            const were = this.readAgain.get(segment.responseId);
            if (!were || were.has(player)) continue;
            this.unfinished.delete(segmentId);
            this.quiet(segmentId);
            this.segments.delete(segmentId);
            this.voice.retract?.(spaceName, segmentId);
            const asker = this.askerIn(spaceName, segment.responseId);
            if (asker !== undefined && !this.voice.sharedWith?.(spaceName, asker) && this.send(spaceName, segment.responseId, segment.words, segment.reading, asker, segment.turnId)) continue;
            if (!segment.heard) this.giveUp(spaceName, segment.responseId, segment.turnId);
        }
    }

    /** Hands words to the voice. False when it would not take them. */
    private send(spaceName: string, responseId: string, words: string, reading: Reading | undefined, onlyFor?: string, turnId: string = responseId): boolean {
        const segmentId = `s${++this.seq}`;
        const maxMs = Math.max(1000, this.limits.maxSeconds * 1000);
        const sent = onlyFor === undefined ? this.voice.say(spaceName, segmentId, words, maxMs) : this.voice.say(spaceName, segmentId, words, maxMs, onlyFor);
        if (!sent) return false;
        this.segments.set(segmentId, { spaceName, responseId, turnId, heard: false, words, ...(onlyFor !== undefined ? { onlyFor } : {}), ...(reading && reading.next < reading.parts.length ? { reading } : {}) });
        const player = playerOf(responseId);
        // A further part said after they left is nobody's to be booked for
        if (player !== undefined && !(turnId !== responseId && this.gone(spaceName, responseId))) {
            remember(this.players, segmentId, player);
            this.voice.noteRecipient?.(player);
        }
        remember(this.unfinished, segmentId, spaceName);
        for (const oldest of this.segments.keys()) {
            if (this.segments.size <= MAX_REMEMBERED) break;
            this.segments.delete(oldest);
        }
        return true;
    }

    private speak(spaceName: string, responseId: string, reply: string, onlyFor?: string): SpeechOutcome {
        if (this.voice.crowded?.(spaceName)) {
            remember(this.said, responseId);
            // A reply that waited for its audience may already be counted: it is given back (nothing happens if it was not)
            this.giveUp(spaceName, responseId);
            return 'unsaid';
        }
        const ask = this.voice.beforeSpeaking;
        if (!ask) return this.say(spaceName, responseId, reply, onlyFor);
        const askedAt = this.now();
        this.checking.add(responseId);
        ask.call(this.voice, spaceName, { turnId: responseId, playerId: playerOf(responseId) }).then(
            (decision) => this.decided(spaceName, responseId, reply, askedAt, decision, onlyFor),
            // Orbit could not be asked: the reply stays in the chat
            () => this.decided(spaceName, responseId, reply, askedAt, { action: 'text' }, onlyFor)
        );
        return 'checking';
    }

    private decided(spaceName: string, responseId: string, reply: string, askedAt: number, decision: TurnDecision, onlyFor?: string): void {
        this.checking.delete(responseId);
        if (decision.action === 'text') {
            remember(this.said, responseId);
            // Nothing is counted for a reply turned down, but one counted just before the bubble went away is
            this.giveUp(spaceName, responseId);
            return;
        }
        if (decision.action === 'wait') {
            this.park(spaceName, { responseId, reply, since: this.now(), ...(onlyFor !== undefined ? { onlyFor } : {}) });
            return;
        }
        // The answer took a moment: a person who started talking meanwhile wins, as for any reply
        if (this.voice.someoneSpeaking(spaceName) || this.voice.lastSpokenToAt(spaceName) > askedAt) {
            this.settle(responseId, false);
            remember(this.said, responseId);
            this.giveUp(spaceName, responseId);
            return;
        }
        this.limits = { ...this.baseLimits, ...decision.limits };
        this.whole = decision.whole === true;
        this.say(spaceName, responseId, reply, onlyFor);
    }

    private say(spaceName: string, responseId: string, reply: string, onlyFor?: string): SpeechOutcome {
        const words = this.wordsFor(reply);
        if (!words) {
            remember(this.said, responseId);
            this.giveUp(spaceName, responseId);
            return 'unsaid';
        }
        // Written for one person, and others would hear it now: it stays in that person's chat, and they are told why
        const to = this.hearingOf(spaceName, responseId, onlyFor);
        if (to === null || (to !== undefined && this.voice.sharedWith?.(spaceName, to))) {
            remember(this.said, responseId);
            this.giveUp(spaceName, responseId);
            this.onKeptQuiet?.(spaceName, responseId);
            return 'unsaid';
        }
        remember(this.said, responseId);
        let first = words;
        let reading: Reading | undefined;
        const asked = this.inFull.has(responseId);
        // They asked to have it read and left while it was being settled: nothing is said, and what was counted is given back
        if (asked && this.gone(spaceName, responseId)) {
            this.giveUp(spaceName, responseId);
            return 'unsaid';
        }
        if ((asked || this.whole) && !reply.includes(NOTHING_SAVED_LINE)) {
            const parts = spokenParts(reply, this.limits.maxChars, this.limits.maxSeconds * this.limits.charsPerSecond);
            first = parts[0] ?? words;
            const present = !asked && onlyFor === undefined ? this.givenTo.get(responseId) : undefined;
            reading = {
                parts,
                next: 1,
                since: this.now(),
                ...(onlyFor !== undefined ? { onlyFor } : {}),
                ...(asked ? {} : { unasked: true as const }),
                ...(present ? { present } : {}),
            };
        }
        if (!this.send(spaceName, responseId, first, reading, to)) {
            this.giveUp(spaceName, responseId);
            return 'unsaid';
        }
        if (!isGreetingReply(responseId)) this.endOlderReadings(spaceName, responseId);
        // Said from here when it had to wait or be checked first: `final` only settles what it can answer at once
        this.settle(responseId, true);
        return 'spoken';
    }
}

/** The person a reply is for, from the id the behaviours give it ("bot-<bot>-player-<id>-<uuid>"). */
export function playerOf(responseId: string): number | undefined {
    const at = responseId.lastIndexOf('-player-');
    if (at < 0) return undefined;
    const digits = /^\d+/.exec(responseId.slice(at + '-player-'.length));
    return digits ? Number(digits[0]) : undefined;
}

function remember<K, V>(map: Map<K, V>, key: K, value: V): void;
function remember<K>(set: Set<K>, key: K): void;
function remember(store: Map<unknown, unknown> | Set<unknown>, key: unknown, value?: unknown): void {
    if (store instanceof Map) store.set(key, value);
    else store.add(key);
    for (const oldest of store.keys()) {
        if (store.size <= MAX_REMEMBERED) break;
        store.delete(oldest);
    }
}
