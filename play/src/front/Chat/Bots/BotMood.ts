import { derived, writable, type Readable } from "svelte/store";
import { stepSignals, workKindOf, type BotSteps, type BotStepKind, type StepSignals } from "./BotSteps";
import { cueForReply, type BrickCue } from "./BrickReaction";

/**
 * How a bot feels and what it is busy with, for the emoji beside its Woka (#1667). The mood comes with a reply the bot
 * sends to the nearby chat; the work comes from the bot's own steps line there. Neither is kept anywhere else: a
 * private job (a direct message) never gets here, so others never see it.
 */

/** A bot's wave when a person told it they are done talking with it (#1670): it comes with no words, and shows like a mood. */
export const WAVE_MOOD = "👋";

/** The moods a bot can show. Anything else a sender puts in is not drawn. */
export const BOT_MOODS = ["😄", "🙂", "😏", "😕", "😟", "😒", "😠", WAVE_MOOD] as const;

/** What each mood is called, so the label for a screen reader matches the emoji (the words are in the video texts). */
export const MOOD_NAME = {
    "😄": "happy",
    "🙂": "content",
    "😏": "cheeky",
    "😕": "puzzled",
    "😟": "worried",
    "😒": "unimpressed",
    "😠": "annoyed",
    [WAVE_MOOD]: "waving",
} as const;

export const WORK_EMOJI: Record<BotStepKind, string> = { read: "📖", search: "🔎", write: "✍️" };

export interface BotFeeling {
    mood?: string;
    /** Changes with every mood that arrives, so the same mood twice still shows twice. */
    moodSeq: number;
    work?: BotStepKind;
    /** A card waits for the person's OK (Living Bricks): the Brick's tile holds its waiting look until this ends. */
    waiting?: boolean;
    /** What the Brick's tile plays once for the reply that just ended, with the face the person's mood gives it. */
    cue?: BrickCue;
    cueFace?: string;
    /** Changes with every cue, so the same cue twice still plays twice. */
    cueSeq?: number;
    /** Changes when someone spoke over the Brick's voice: its speaking pose ends at once. */
    quietSeq?: number;
}

type FeelingState = BotFeeling & { writing?: boolean };
const feelings = writable<ReadonlyMap<string, FeelingState>>(new Map());
let seq = 0;

function change(id: string, update: (feeling: FeelingState) => FeelingState | undefined): void {
    feelings.update((all) => {
        const next = new Map(all);
        const changed = update(all.get(id) ?? { moodSeq: 0 });
        if (changed) next.set(id, changed);
        else next.delete(id);
        return next;
    });
}

function worthKeeping(feeling: FeelingState): boolean {
    return !!(feeling.mood || feeling.work || feeling.writing || feeling.waiting || feeling.cue || feeling.quietSeq);
}

/** A bot's reply came with this mood, or with none (a reply without one clears the last). */
export function setBotMood(id: string, mood: string | undefined): void {
    const known = (BOT_MOODS as readonly string[]).includes(mood ?? "") ? mood : undefined;
    change(id, (feeling) => {
        const next = { ...feeling, mood: known, moodSeq: known ? ++seq : feeling.moodSeq };
        return worthKeeping(next) ? next : undefined;
    });
}

/** What the bot is busy with now, or undefined when it is not working. */
export function setBotWork(id: string, work: BotStepKind | undefined): void {
    change(id, (feeling) => {
        const next = { ...feeling, work };
        return worthKeeping(next) ? next : undefined;
    });
}

/** A nearby reply can be in progress between two tool steps. */
export function setBotWriting(id: string, writing: boolean): void {
    change(id, (feeling) => {
        const next = { ...feeling, writing };
        return worthKeeping(next) ? next : undefined;
    });
}

export function botFeeling(id: string): Readable<BotFeeling | undefined> {
    return derived(feelings, (all) => {
        const state = all.get(id);
        if (!state) return undefined;
        const { writing, ...feeling } = state;
        if (writing && !feeling.work) feeling.work = "write";
        return feeling;
    });
}

/**
 * How one nearby reply went so far, kept per bot so the Brick's tile can tell a celebration from a failure (Living
 * Bricks). It is built only from the bot's nearby chat: a direct message never gets here. It lives until the reply's
 * answer and its steps line are both in, then goes.
 */
interface ReplyState {
    /** The steps line's own response id: the answer has another, and ids can rotate. */
    stepsId: string;
    signals: StepSignals;
    /** The steps line ended (done or stopped). */
    ended: boolean;
    /** The concern look was already played for this reply. */
    concerned: boolean;
    /** The answer came before the steps line ended: the person's mood on it, held until the line ends. */
    answered?: { mood: string | undefined };
    at: number;
    timer?: ReturnType<typeof setTimeout>;
}

/** A reply left half-matched this long is forgotten: a later reply must not pick it up. */
const REPLY_STATE_TTL_MS = 20_000;
/** An answer waits this long for its steps line to end; after that the Brick just looks up, calm. */
const STEPS_END_WAIT_MS = 4_000;

const replies = new Map<string, ReplyState>();
/** Bots whose last reply ended in confetti: the next celebration is a plain hop. */
const celebrated = new Set<string>();
let cueCounter = 0;

function moodNameOf(mood: string | undefined): string | undefined {
    return mood ? (MOOD_NAME as Record<string, string>)[mood] : undefined;
}

function dropReply(id: string): void {
    const reply = replies.get(id);
    if (reply?.timer) clearTimeout(reply.timer);
    replies.delete(id);
}

function playCue(id: string, cue: BrickCue | undefined, face: string | undefined): void {
    if (!cue) {
        celebrated.delete(id);
        return;
    }
    if (cue === "confetti") celebrated.add(id);
    else celebrated.delete(id);
    change(id, (feeling) => ({ ...feeling, cue, cueFace: face, cueSeq: ++cueCounter }));
}

function liveReply(id: string, now: number): ReplyState | undefined {
    const reply = replies.get(id);
    if (reply && now - reply.at > REPLY_STATE_TTL_MS) {
        dropReply(id);
        return undefined;
    }
    return reply;
}

/**
 * The bot's steps line for a reply arrived or changed (nearby chat only): the work it shows beside the Woka, whether a
 * card waits for the OK, and how the reply went so far. A reply that stops part-way plays the concern look at once,
 * since no answer may follow.
 */
export function noteBotSteps(id: string, stepsId: string, steps: BotSteps, nowMs = Date.now()): void {
    const signals = stepSignals(steps);
    let reply = liveReply(id, nowMs);
    if (!reply || reply.stepsId !== stepsId) {
        dropReply(id);
        reply = { stepsId, signals, ended: false, concerned: false, at: nowMs };
        replies.set(id, reply);
    }
    reply.signals = signals;
    reply.at = nowMs;
    reply.ended = steps.state !== "working";
    change(id, (feeling) => {
        const next = { ...feeling, work: workKindOf(steps), waiting: signals.waiting };
        return worthKeeping(next) ? next : undefined;
    });
    if (reply.ended && signals.failed && !reply.concerned) {
        reply.concerned = true;
        playCue(id, "concern", undefined);
        reply.answered = undefined;
        return;
    }
    // The answer was waiting for this line to end
    if (reply.ended && reply.answered) {
        const { mood } = reply.answered;
        dropReply(id);
        playCue(id, cueForReply({ mood: moodNameOf(mood), ...signals }, celebrated.has(id)), moodNameOf(mood));
    }
}

/** A steps line that stopped being "working" for good, or the work it showed went stale: nothing waits any more. */
export function clearBotWork(id: string): void {
    change(id, (feeling) => {
        const next = { ...feeling, work: undefined, waiting: false };
        return worthKeeping(next) ? next : undefined;
    });
}

/** The OK a card waited for is answered: the waiting look ends. */
function clearBotWaiting(id: string): void {
    change(id, (feeling) => {
        if (!feeling.waiting) return feeling;
        const next = { ...feeling, waiting: false };
        return worthKeeping(next) ? next : undefined;
    });
}

/**
 * The bot's reply ended with its answer (or a wave, which has no words): its mood shows, and the tile plays what fits
 * the reply, once. An answer that comes before its steps line ends waits for that, so a celebration is only played
 * when every step worked. If the line does not end soon, the Brick looks up and stays calm.
 */
export function finishBotReply(id: string, mood: string | undefined, nowMs = Date.now()): void {
    setBotMood(id, mood);
    const reply = liveReply(id, nowMs);
    const face = moodNameOf(mood);
    if (!reply) {
        // A plain answer with no steps line of its own: the card that waited for an OK was answered, so the waiting look ends
        clearBotWaiting(id);
        playCue(
            id,
            cueForReply(
                { mood: face, failed: false, waiting: false, hadWork: false, allOk: false },
                celebrated.has(id)
            ),
            face
        );
        return;
    }
    if (reply.concerned) {
        // The concern look already played for this reply: nothing playful follows it
        dropReply(id);
        return;
    }
    if (!reply.ended) {
        reply.answered = { mood };
        if (reply.timer) clearTimeout(reply.timer);
        reply.timer = setTimeout(() => {
            const waiting = replies.get(id);
            if (!waiting?.answered) return;
            dropReply(id);
            playCue(id, "up", face);
        }, STEPS_END_WAIT_MS);
        return;
    }
    dropReply(id);
    playCue(id, cueForReply({ mood: face, ...reply.signals }, celebrated.has(id)), face);
}

/** The reply ended in an error: the concern look, once, and nothing playful for this reply. */
export function noteBotError(id: string): void {
    dropReply(id);
    playCue(id, "concern", undefined);
}

/** Someone spoke over the bot's voice: its speaking pose ends at once. */
export function cutBotSpeech(id: string): void {
    change(id, (feeling) => ({ ...feeling, quietSeq: ++cueCounter }));
}

/** A bot left, or the chat it was in closed: its emoji goes with it (one bot's, or every bot's when no id is given). */
export function forgetBotFeelings(id?: string): void {
    if (id === undefined) {
        for (const key of [...replies.keys()]) dropReply(key);
        celebrated.clear();
    } else {
        dropReply(id);
        celebrated.delete(id);
    }
    feelings.update((all) => {
        if (id === undefined) return all.size ? new Map() : all;
        if (!all.has(id)) return all;
        const next = new Map(all);
        next.delete(id);
        return next;
    });
}
