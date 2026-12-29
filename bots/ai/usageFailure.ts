/**
 * Why a call to the model failed, as the usage report says it to Orbit, so the cause is read on a screen there and not only in a server
 * log: one fixed word and the model's name. Never the provider's own words, which can quote what was sent (#1841).
 */
import { failReasonOf, TOO_LONG_REFUSAL, type KeyFailReason } from './keyRefusal';
import { refusalReason } from './replyProblem';

export interface UsageFailure {
    /** The words Orbit keeps (its lib/ai-failure.ts); it reads any other as "other". */
    errorReason: KeyFailReason | 'too_long' | 'other';
    /** Left out when it is not a name we may show (an address typed where a model goes). */
    model?: string;
}

export interface FailedCall {
    status?: number;
    errorText?: string;
    refusal?: string;
    tooLong?: boolean;
}

/** A model's name and nothing else: an address or a key typed where a model goes is dropped. */
const MODEL_NAME = /^~?[\w.\-:/@+]{1,99}$/;
/** An address, a path, a host, an email, `user:password@host`, or the way the common providers start a key. */
const NOT_A_MODEL =
    /:\/\/|@[\w-]+\.[a-z]{2,}|:[^/]*@|^(?:sk|pk|rk|gh[pousr])[-_]|^AIza|^[./]|^~[./]|\.\.|^localhost\b|^\d{1,3}(?:\.\d{1,3}){3}|^[\w-]+(?:\.[\w-]+)+:\d{2,5}(?:\/|$)|^[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|ai|dev|app|co|cloud|local|internal|lan)(?:[/:]|$)|^(?:gsk|xai|hf|r8|pplx|nvapi)[-_]|^(?:AKIA|ASIA)[A-Z0-9]{12}|^eyJ|[a-z0-9]{24,}|^[\w-]+:\d{2,5}(?:\/|$)|^[\w.-]+:\d\/|^[a-z]:\/|^[^/]*\.[^/]*\/|(?:^|\/)(?:home|Users)\/|\.[a-z]{2,}$/i;
/**
 * The families of model the providers sell. A name must hold one, so that a key or a host no rule above knows is dropped too. A name
 * outside them is left out: the row still says why the call failed.
 */
const MODEL_FAMILY =
    /(?:^|[^a-z])(?:gpt|chatgpt|o[1-9](?![a-z0-9])|claude|sonnet|opus|haiku|gemini|gemma|llama|codellama|tinyllama|llava|mistral|mixtral|ministral|magistral|devstral|codestral|leanstral|pixtral|voxtral|deepseek|qwen|qwq|kimi|moonshot|glm|grok|command|compound|phi|minimax|nova|sonar|nemotron|whisper|tts|orpheus|bulbul|flux|dall-e|embed|rerank|bge|hermes|jamba|mimo|doubao|hunyuan|ernie|granite|falcon|olmo|starcoder|smollm|minicpm|moondream|vicuna|zephyr|wizardlm|dolphin|mythomax|magnum|muse|reka|lfm|sarvam|allam|palmyra)/i;

/** `call` is the call that failed, or nothing (or nothing known of it) when the reply broke somewhere else: that is `other`, never guessed to be the provider's. */
export function usageFailureOf(call: FailedCall | null | undefined, model: unknown): UsageFailure {
    const name = typeof model === 'string' ? model.trim() : '';
    const named = MODEL_NAME.test(name) && !NOT_A_MODEL.test(name) && MODEL_FAMILY.test(name) ? { model: name } : {};
    if (!call || (call.status === undefined && !call.errorText && !call.refusal && !call.tooLong)) return { errorReason: 'other', ...named };
    const refusal = call.refusal ?? refusalReason(call.errorText);
    const tooLong = call.tooLong || call.status === 413 || refusal?.split(';')[0].trim() === TOO_LONG_REFUSAL;
    return { errorReason: tooLong ? 'too_long' : failReasonOf(call.status, refusal) ?? 'other', ...named };
}
