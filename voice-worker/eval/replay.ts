import { BotAttention } from '../../bots/client/BotAttention.ts';
import { applyDraftEvent, type BotVoiceDraft } from '../../play/src/front/Chat/Bots/BotVoiceDraft.ts';
import { Counters } from '../src/counters.ts';
import { DEFAULT_PAUSE_MS, MAX_TEXT_CHARS, Recognition, type RecognitionOptions } from '../src/recognition.ts';
import type { RecognizerFactory } from '../src/recognizer.ts';
import type { Clip, Hypothesis, Label, Token, Trace, Variant } from './corpus.ts';

export interface DecisionInput {
    line: string;
    brickName: string;
    people: number;
    askedQuestion: boolean;
    secondsSinceReply: number | null;
}
export type Outcome = 'send' | 'clear' | 'review';
export type Decide = (input: DecisionInput) => Promise<Outcome>;
export interface Observation {
    wrongPreview: boolean;
    wrongFinal: boolean;
    preview: boolean;
    final: boolean;
    published: boolean;
    review: boolean;
    answered?: boolean;
    delayMs?: number;
    usage?: Trace['usage'];
}

// Reproduce an annotated provider stream without uploading audio. The worker still decides whether
// audio opens a stream, when it ends and what happens on failure. One recording = one labeled turn.
export function recorded(trace: Trace): RecognizerFactory {
    let opened = false;
    return events => {
        if (opened) throw new Error('multiple_turns');
        opened = true;
        let at = 0;
        function emit(callback: (text: string, tokens?: readonly Token[]) => void, hypothesis: Hypothesis) {
            callback(hypothesis.text, hypothesis.tokens);
        }
        function preview() {
            if (at < trace.previews.length) emit(events.partial, trace.previews[at++]);
        }
        return {
            push: preview,
            pauseMs: trace.pauseMs,
            finish: () => {
                while (at < trace.previews.length) preview();
                const failed: (text: string, failure?: { status?: number }, tokens?: readonly Token[]) => void = events.failed;
                if (trace.failure) failed(trace.final.text, undefined, trace.final.tokens);
                else emit(events.final, trace.final);
            },
            close: () => undefined,
        };
    };
}

export function fakeDecision(result: Trace['decision']): Decide {
    if (!result) throw new Error('missing_measurement');
    return async () => {
        if (result === 'error' || result === 'timeout') throw new Error(result);
        return result;
    };
}

export function attentionFor(label: Label) {
    let now = 0;
    const gate = new BotAttention(label.brickName, label.followUpSeconds, () => label.summoned, () => label.busy, () => now);
    gate.personJoined('space', 1);
    if (label.people > 1) gate.personJoined('space', 2);
    if (label.secondsSinceReply !== null) {
        gate.answered('space', 1);
        now = label.secondsSinceReply * 1000;
    }
    return gate;
}

export function inputFor(label: Label, line: string): DecisionInput {
    const { brickName, people, askedQuestion, secondsSinceReply } = label;
    return { line, brickName, people, askedQuestion, secondsSinceReply };
}

type Hearing = Pick<RecognitionOptions, 'factory'> & Partial<Omit<RecognitionOptions, 'factory' | 'send' | 'counters'>>;
export interface Pipeline {
    hearing?: (request: { hints: readonly string[]; strict: boolean; checked: boolean }, trace: Trace) => Hearing;
    decide?: Decide;
    /** The route asks for a decision: a clip that reaches that step without a recorded one stops the run. */
    needsDecision?: boolean;
}

export function requestFor(label: Label, variant: Variant) {
    return {
        hints: label.fixed ? [label.fixed] : variant === 'current' ? [] : label.expected,
        strict: variant === 'strict', checked: variant === 'checked',
    };
}

export function workerReplay(clip: Clip, variant: Variant, trace: Trace, hearing?: Pipeline['hearing']) {
    const config = hearing?.(requestFor(clip.sample, variant), trace) ?? { factory: recorded(trace) };
    const messages: Parameters<RecognitionOptions['send']>[0][] = [];
    const counters = new Counters();
    const worker = new Recognition({
        maxUtteranceMs: 180_000, // server.ts DEFAULT_MAX_UTTERANCE_SECONDS
        ...config,
        counters,
        send: message => messages.push(message),
    });
    const feed = (pcm16k: Int16Array) => worker.sink({ participantId: 'speaker', epoch: 1, droppedMs: 0, pcm16k });
    try {
        for (let pos = 0; pos < clip.pcm.length; pos += 320) feed(clip.pcm.subarray(pos, pos + 320));
        const pause = trace.pauseMs ?? config.pauseMs ?? DEFAULT_PAUSE_MS;
        for (let ms = 0; ms < pause && counters.get('speech_turns') && !messages.some(m => m.type === 'user.turn'); ms += 20) {
            feed(new Int16Array(320));
        }
        const turns = counters.get('speech_turns');
        if (turns > 1 || messages.filter(m => m.type === 'user.turn').length !== turns) throw new Error('incomplete_turn');
        return messages;
    } finally {
        worker.dispose();
    }

}

// The baseline stops at the client's send action. A reply requires independent evidence.
export async function replay(clip: Clip, variant: Variant, trace: Trace, pipeline: Pipeline = {}): Promise<Observation> {
    const label = clip.sample;
    const attention = attentionFor(label);
    const result: Observation = {
        preview: false, wrongPreview: false, final: false, wrongFinal: false, review: false, published: false,
        delayMs: trace.delayMs, usage: trace.usage,
    };
    let drafts: BotVoiceDraft[] = [];
    for (const event of workerReplay(clip, variant, trace, pipeline.hearing)) {
        if (event.type !== 'user.partial' && event.type !== 'user.turn') continue;
        const text = event.text ?? '';
        const draft = { botId: 'bot', botName: label.brickName, turnId: event.turnId, text };
        if (event.type === 'user.partial') {
            if (!text || !attention.hears('space', 1, text, true)) continue;
            drafts = applyDraftEvent(drafts, { ...draft, kind: 'live' }).drafts;
            result.preview = true;
            // The worker clips what it sends, so the recorded words are clipped the same way before they are compared
            result.wrongPreview ||= trace.previews.some(p => p.text.slice(0, MAX_TEXT_CHARS).trim() === text && p.wrong);
            continue;
        }
        if (event.outcome === 'cleared' || !text) continue;
        if (event.outcome === 'final') {
            result.final = true;
            result.wrongFinal = trace.final.text.trim() ? trace.final.wrong : trace.previews.at(-1)?.wrong ?? false;
        }
        if (!attention.hears('space', 1, text, true)) continue;
        let outcome: Outcome = event.outcome === 'lost' ? 'review' : 'send';
        // Outside the try: a missing measurement stops the run, it is never counted as a review
        if (outcome === 'send' && pipeline.needsDecision && !pipeline.decide) throw new Error('missing_measurement');
        if (outcome === 'send' && pipeline.decide) {
            try {
                outcome = await pipeline.decide(inputFor(label, text));
            } catch {
                outcome = 'review';
            }
        }
        if (outcome === 'clear') continue;
        if (outcome !== 'send') result.review = true;
        else result.published = !!applyDraftEvent(drafts, { ...draft, kind: 'final' }).send;
    }
    if (trace.answered && !result.published) throw new Error('inconsistent_reply');
    result.answered = result.published ? trace.answered : false;
    return result;
}
