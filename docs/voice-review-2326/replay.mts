import { score, type Run } from '../../voice-worker/eval/score.ts';
import { syntheticClips } from '../../voice-worker/eval/fixtures.ts';
import { recorded, workerReplay, inputFor, type Observation } from '../../voice-worker/eval/replay.ts';
import { groupOf } from '../../voice-worker/eval/corpus.ts';
import { measuredRules } from '../../voice-worker/src/transcript.ts';
import { BotAttention } from '../../bots/client/BotAttention.ts';
import { VoiceCalls, type LinkHandlers, type GameSide } from '../../bots/voice/VoiceCalls.ts';
import { addressDecision } from '../../bots/voice/AddressedSpeech.ts';
import {
    parseBotVoiceDraft,
    VoiceDraftHistory,
    cardToShow,
    type BotVoiceDraft,
} from '../../play/src/front/Chat/Bots/BotVoiceDraft.ts';
import { isDeepStrictEqual } from 'node:util';

const counts: Record<string, Record<string, number>> = {};
const flags: Record<string, number> = {};
const flag = (code: string) => {
    flags[code] = (flags[code] || 0) + 1;
};
const run: Run = async (clip, variant, trace) => {
    const label = clip.sample;
    const group = groupOf(label);
    const row = (counts[variant + '-' + group] ??= {});
    const inc = (code: string) => {
        row[code] = (row[code] || 0) + 1;
    };
    const result: Observation = {
        preview: false,
        wrongPreview: false,
        final: false,
        wrongFinal: false,
        review: false,
        published: false,
    };
    const space = 'space';
    const botId = 'demo';
    const bot = 'room_9';
    const to = 'speaker';
    const people = Array.from({ length: label.people }, (_, i) => ({
        spaceUserId: i ? 'other' + i : to,
        uuid: 'user' + i,
        tags: [],
        name: 'demo',
    }));
    let now = 0;
    const attention = new BotAttention(
        label.brickName,
        label.followUpSeconds,
        () => label.summoned,
        () => label.busy,
        () => now
    );
    for (let i = 1; i <= label.people; i++) attention.personJoined(space, i);
    if (label.secondsSinceReply !== null) {
        attention.answered(space, 1);
        attention.replied(space, 1, label.askedQuestion ? '?' : '.');
        now = label.secondsSinceReply * 1000;
    }
    let handlers!: LinkHandlers;
    const messages: any[] = [];
    const drafts: any[] = [];
    const history = new VoiceDraftHistory();
    let state: BotVoiceDraft[] = [];
    const game: GameSide = {
        botSpaceUserId: (s) => (s === space ? bot : undefined),
        sendSignal: () => {},
        sendStart: () => {},
        sendDisconnect: () => {},
        sendStatus: () => {},
        sendDraft: (s, id, d) => {
            if (s !== space || id !== to) flag('not_private');
            drafts.push(d);
        },
    };
    const calls = new VoiceCalls(botId, game, (h) => {
        handlers = h;
        return {
            isUp: () => true,
            send: (message: any) => {
                messages.push(message);
                return true;
            },
            close: () => {},
        };
    });
    calls.botName = label.brickName;
    calls.groupGate = true;
    calls.hears = (s, who, line) => attention.attention(s, 1, line, true) !== 'ignored';
    calls.canPostSpeech = async (s, who) => s === space && who === to;
    calls.onSpoke = (s, who) => attention.spoke(s, 1);
    calls.replyFacts = (s, who) => attention.replyFacts(s, 1);
    calls.onAddressDecision = (reason) => inc('reason_' + reason);
    calls.checkAddressed = async (input, signal) => {
        inc('asked');
        if (signal.aborted) flag('asked_after_abort');
        if (!isDeepStrictEqual(input, inputFor(label, input.line))) flag('input_mismatch');
        const decision = trace.decision;
        if (decision === 'error') throw new Error('scripted_error');
        if (decision === 'timeout')
            return addressDecision({ outcome: 'review', reason: 'timeout', addressed: null, score: null });
        if (decision === 'send')
            return addressDecision({ outcome: 'send', reason: 'addressed', addressed: true, score: 1 });
        if (decision === 'clear')
            return addressDecision({ outcome: 'clear', reason: 'not_addressed', addressed: false, score: 0 });
        if (decision === 'review')
            return addressDecision({ outcome: 'review', reason: 'uncertain', addressed: null, score: 0.5 });
        throw new Error('missing_script');
    };
    try {
        calls.spaceUsers(space, people as never);
        calls.handlePrivateEvent({
            spaceName: space,
            receiverUserId: bot,
            sender: people[0],
            spaceEvent: {
                event: { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: to, initiator: false } },
            },
        } as never);
        const lane = messages.find((m) => m.type === 'lane.open');
        if (!lane || lane.mode !== 'talk' || lane.participantId !== to || lane.epoch !== 1)
            throw new Error('invalid_lane');
        const events = workerReplay(clip, variant, trace, (req, t) => ({
            factory: recorded(t),
            languagesFor: () => req.hints,
            calibration: req.checked ? measuredRules.get(label.source.adapter) : undefined,
        }));
        for (const event of events) {
            if (event.type === 'user.retracted') inc('worker_retractions');
            if (event.type === 'user.turn') {
                inc('worker_' + event.outcome);
                if (event.outcome === 'final' && event.text) {
                    result.final = true;
                    result.wrongFinal = trace.final.text.trim()
                        ? trace.final.wrong
                        : trace.previews.at(-1)?.wrong ?? false;
                }
            }
            handlers.onMessage({ ...event, sessionId: lane.sessionId } as never);
        }
        // All fakes settle immediately on the microtask queue. Do not use elapsed time as a latency observation.
        await new Promise<void>((resolve) => setImmediate(resolve));
        for (const draft of drafts) {
            const event = parseBotVoiceDraft({ ...draft, botId }, label.brickName, bot);
            if (!event) {
                flag('invalid_draft');
                continue;
            }
            const change = history.apply(state, event);
            state = change.drafts;
            const card = cardToShow(state);
            if (card?.state === 'live') {
                result.preview = true;
                result.wrongPreview ||= trace.previews.some((p) => p.text.trim() === card.text && p.wrong);
            }
            if (change.send) {
                if (result.published) flag('duplicate_publication');
                result.published = true;
                const receipt = calls.acceptSpoken(space, to, change.send.turnId, change.send.text);
                if (receipt !== 'new') flag('invalid_receipt');
                if (calls.acceptSpoken(space, to, change.send.turnId, change.send.text) !== 'duplicate')
                    flag('receipt_not_idempotent');
                inc('receipt');
            }
        }
        const last = cardToShow(state);
        result.review = last?.state === 'review' || last?.state === 'lost';
        if (result.review && result.published) flag('sent_and_reviewed');
        if (last && !result.review) flag('unfinished_card');
        if (!drafts.length) flag('no_disposition');
        if (!result.published) result.answered = false;
        inc(
            (label.recipient === 'brick' ? 'prompt_' : 'side_') +
                (result.published ? 'sent' : result.review ? 'review' : 'clear')
        );
        if (label.recipient === 'brick' && !result.published && !result.review)
            inc(
                label.scenario === 'misheard-name'
                    ? 'loss_name'
                    : label.scenario === 'names-and-numbers'
                    ? 'loss_strict_names'
                    : 'loss_other'
            );
        return result;
    } finally {
        calls.shutdown();
    }
};
async function main() {
    const observations = await score(syntheticClips(), 'held-out', 'fake', run);
    const summary = observations.map((r) => ({
        variant: r.variant,
        group: r.group,
        n: r.clips,
        prompt: [r.promptSent.count, r.promptReviewed.count, r.promptLost.count],
        side: [
            r.sidePublished.count,
            counts[r.variant + '-' + r.group].side_review || 0,
            counts[r.variant + '-' + r.group].side_clear || 0,
        ],
        preview: [r.wrongPreview.count, r.wrongPreview.total],
        final: [r.wrongFinal.count, r.wrongFinal.total],
        ...counts[r.variant + '-' + r.group],
    }));
    counts['checked-en'] = {};
    const clip = syntheticClips().find(
        (c) => c.sample.split === 'held-out' && c.sample.scenario === 'short'
    )!;
    const base = clip.sample.traces.checked!;
    const withdrawn = { text: '', wrong: false };
    const nonSpeech = { text: '[noise]', wrong: false };

    for (const trace of [
        { ...base, previews: [base.final, withdrawn], final: withdrawn },
        { ...base, previews: [base.final, nonSpeech], final: withdrawn },
        { ...base, previews: [base.final, nonSpeech, base.final], final: base.final },
    ])
        await run(clip, 'checked', trace);
    const metrics = counts['checked-en'];
    if (
        metrics.worker_retractions !== 3 ||
        metrics.asked !== 1 ||
        metrics.receipt !== 1 ||
        metrics.worker_cleared !== 2
    )
        flag('unexpected_flow');
    console.log(JSON.stringify({ flags, summary, retraction: metrics }, null, 2));
    if (Object.keys(flags).length) process.exitCode = 1;
}
main().catch(() => {
    console.error('combined_eval_failed');
    process.exitCode = 2;
});
