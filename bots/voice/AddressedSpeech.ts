/**
 * The whole input to Orbit's addressed check. Keep this an allowlist: the model gets no identifiers, audio, chat
 * history, drafts or earlier replies. Only Orbit can interpret a score against the calibration for its Live revision.
 */
export interface AddressInput {
    line: string;
    brickName: string;
    people: number;
    askedQuestion: boolean;
    secondsSinceReply: number | null;
}

type ReviewReason = 'uncertain' | 'no_live_route' | 'route_changed' | 'timeout' | 'invalid_result' | 'unavailable' | 'uncalibrated';
export type AddressDecision =
    | { outcome: 'send'; reason: 'addressed' }
    | { outcome: 'clear'; reason: 'not_addressed' }
    | { outcome: 'review'; reason: ReviewReason };

const invalid: AddressDecision = { outcome: 'review', reason: 'invalid_result' };

/** Never forward provider text, unrecognised reasons, thresholds or scores. Missing/conflicting fields cannot send. */
export function addressDecision(value: unknown): AddressDecision {
    if (!value || typeof value !== 'object') return invalid;
    const { outcome, reason, addressed, score } = value as Record<string, unknown>;
    if (outcome === 'review') {
        switch (reason) {
            case 'uncertain':
            case 'no_live_route':
            case 'route_changed':
            case 'timeout':
            case 'invalid_result':
            case 'unavailable':
            case 'uncalibrated':
                return { outcome, reason };
            default:
                return invalid;
        }
    }
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) return invalid;
    if (outcome === 'send' && reason === 'addressed' && addressed === true) return { outcome, reason };
    if (outcome === 'clear' && reason === 'not_addressed' && addressed === false) return { outcome, reason };
    return invalid;
}

// Same permitted words as voice-worker/src/yieldControl.ts, but the worker may stop playback on a prefix.
// Here every word, including any number, must be part of a standalone command.
const openers = new Set(['please', 'ok', 'okay', 'oh', 'hey', 'um', 'uh', 'so', 'just', 'no', 'يا', 'طيب', 'لو', 'سمحت']);
const commands = new Set([
    'stop', 'wait', 'pause', 'enough', 'quiet', 'shush', 'shh', 'silence',
    'وقف', 'قف', 'توقف', 'استنى', 'استنا', 'انتظر', 'اسكت', 'خلاص',
    'hold on', 'hold up', 'hang on', 'be quiet', 'shut up', 'one second', 'one sec', 'لحظة واحدة', 'دقيقة بس',
]);

export function standaloneStop(text: string): boolean {
    const words = text.toLowerCase().replace(/[\u2019]/g, "'").split(/[^\p{L}\p{N}\p{M}']+/u).filter(Boolean);
    for (let i = 0; i < 2 && openers.has(words[0]); i++) words.shift();
    return commands.has(words.join(' '));
}
