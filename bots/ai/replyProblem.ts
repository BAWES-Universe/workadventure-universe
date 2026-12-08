/**
 * Why a reply left the person with nothing (#1498). Without this, a reply that failed or came back empty showed
 * "Couldn't answer" in a direct message and left no line in the logs, no error on the Sentry span and no PostHog event.
 */

export interface ReplyFacts {
    /** A call to the provider failed. */
    error: boolean;
    errorStatus?: number;
    /** Why the provider ended the call, when it said. */
    finishReason?: string;
    /** The reply has words, or the model called a tool. */
    answered: boolean;
    outputTokens: number;
    /** Thinking tokens inside outputTokens. */
    reasoningTokens: number;
    /** The longest reply the bot was allowed. */
    maxTokens?: number;
}

/** The reasons a provider gives for ending a call; anything else is not copied into a log, since it comes from outside. */
const KNOWN_FINISH_REASONS = new Set([
    'stop', 'length', 'tool_calls', 'function_call', 'content_filter', 'end_turn', 'max_tokens', 'tool_use',
    'stop_sequence', 'pause_turn', 'refusal', 'safety', 'recitation', 'other', 'error',
]);

/** One plain line saying why the reply has nothing in it, or undefined when it has an answer. Never the conversation, and never the provider's own words. */
export function replyProblem(facts: ReplyFacts): string | undefined {
    if (facts.error) {
        const status = facts.errorStatus ? ` (${facts.errorStatus})` : '';
        // Only the status: what the provider said can quote the conversation, and this line goes to logs, Sentry and PostHog
        return `the provider failed${status}`;
    }
    if (facts.answered) return undefined;
    const limit = facts.maxTokens ? ` of ${facts.maxTokens} allowed` : '';
    // All of it went on thinking and it hit the longest reply: the limit is too low for this model
    const reason = facts.finishReason?.toLowerCase();
    const known = reason && KNOWN_FINISH_REASONS.has(reason) ? reason : undefined;
    const why = reason === 'length' ? 'it reached the longest reply' : `it stopped (${facts.finishReason === undefined ? 'no reason given' : known ?? 'an unrecognised reason'})`;
    return `no words and no tool call: ${why}, ${facts.outputTokens} tokens used${limit}, ${facts.reasoningTokens} on thinking`;
}

/** "OpenAI API error: 400 " in front of what the provider said. */
const API_ERROR_PREFIX = /^[A-Za-z0-9 ._-]{0,40}\bAPI error:\s*\d{3}\s*/i;

/** A name a provider gives a field in its own answer (`max_tokens`, `tools[3].function.name`), never a sentence. */
const FIELD_PATH = /^[a-z][a-z0-9_]{0,39}(?:\[\d{1,3}\])?(?:\.[a-z][a-z0-9_]{0,39}(?:\[\d{1,3}\])?){0,3}$/;
/** A provider's own short code for an error (`unsupported_parameter`, `model_not_found`). */
const ERROR_CODE = /^[a-z][a-z0-9_.-]{0,39}$/;

/** What a refusal was about, in fixed words only, from the first match each (the provider's own words are never copied). */
const REFUSAL_KINDS: Array<[RegExp, string]> = [
    [/responses api|\/v1\/responses/i, 'needs the Responses API'],
    [/function tools?|tool[_ ]?calls?|\btools?\b[^.]{0,80}(?:not supported|unsupported)|(?:not supported|unsupported)[^.]{0,80}\btools?\b/i, 'tools not supported'],
    [/unsupported (?:parameter|value)|not supported with this model|unknown parameter|unrecognized request argument|extra inputs? are not permitted/i, 'a request field is refused'],
    [/context length|context window|too many tokens|maximum context|too long|string too long/i, 'too long for the model'],
    [/model[^.]{0,60}(?:does not exist|not found|not available|no access|do not have access)|does not exist or you do not have access/i, 'model not found for this key'],
    [/insufficient[_ ]quota|exceeded your current quota|billing|out of credit/i, 'out of credit'],
    [/invalid[_ ]api[_ ]key|incorrect api key|unauthori[sz]ed|authentication/i, 'key rejected'],
    [/rate limit|too many requests|overloaded|capacity/i, 'busy or rate limited'],
    [/content[_ ]filter|safety|policy|refus/i, 'blocked by the provider\'s policy'],
    [/invalid (?:json|schema|request)|schema|malformed/i, 'request shape refused'],
];
/** The request fields we send, the only field names a note about a refusal may carry from the provider's words. */
const REQUEST_FIELDS = [
    'max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'stream_options', 'include_usage', 'stream', 'tools', 'tool_choice', 'parallel_tool_calls',
    'reasoning_effort', 'prompt_cache_key', 'presence_penalty', 'frequency_penalty', 'response_format', 'enable_thinking', 'thinking', 'seed', 'stop', 'user',
    'store', 'metadata', 'verbosity', 'messages', 'functions',
];
export const REFUSAL_REASON_MAX = 160;

/**
 * Why the provider turned a call down, in a fixed vocabulary, fit for a log line (a repeated 400 left no reason anywhere, 8 Dec). Provider text can
 * quote what it was sent, and an earlier rule keeps what a provider wrote out of logs, Sentry and PostHog (#1841), so none of its sentence is
 * copied. What goes out is only: which of a short list of kinds the text matched ("needs the Responses API", "a request field is refused", "too long
 * for the model"), which of the request fields WE send it named (`max_tokens`, `temperature`...), and the `param` and `code` the provider's JSON
 * gives in its own structured fields when they are shaped like a field path or a short code. Nothing from a message or a quote.
 */
export function refusalReason(errorText: string | undefined): string | undefined {
    if (!errorText) return undefined;
    const text = errorText.replace(API_ERROR_PREFIX, '');
    const kinds = REFUSAL_KINDS.filter(([pattern]) => pattern.test(text)).map(([, kind]) => kind);
    const fields = REQUEST_FIELDS.filter((field) => new RegExp(`(?<![A-Za-z0-9_])${field}(?![A-Za-z0-9_])`).test(text));
    const param = /"param"\s*:\s*"([^"]{1,60})"/.exec(text)?.[1];
    const code = /"code"\s*:\s*"([^"]{1,40})"/.exec(text)?.[1];
    const parts = [
        kinds.length ? kinds.join(' + ') : 'kind not recognised',
        ...(fields.length ? [`fields: ${fields.join(', ')}`] : []),
        ...(param && FIELD_PATH.test(param) ? [`param ${param}`] : []),
        ...(code && ERROR_CODE.test(code) ? [`code ${code}`] : []),
    ];
    const reason = parts.join('; ');
    return reason.length > REFUSAL_REASON_MAX ? `${reason.slice(0, REFUSAL_REASON_MAX - 1)}…` : reason;
}
