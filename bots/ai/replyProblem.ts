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

/**
 * The numbers of a make or change that was cut off at the reply's length limit: how much of the limit was used, and how much of that went on
 * thinking. Never the file's text or the conversation.
 */
export function cutOffWriteProblem(facts: { outputTokens: number; reasoningTokens: number; maxTokens?: number }): string {
    const limit = facts.maxTokens ? ` of ${facts.maxTokens} allowed` : '';
    return `${facts.outputTokens} tokens used${limit}, ${facts.reasoningTokens} on thinking`;
}

/** "OpenAI API error: 400 " in front of what the provider said. */
const API_ERROR_PREFIX = /^[A-Za-z0-9 ._-]{0,40}\bAPI error:\s*\d{3}\s*/i;

/** The only error codes a provider's `code` is kept for: fixed words, never whatever a server wrote (a custom endpoint can echo anything). */
const KNOWN_CODES = new Set([
    'unsupported_parameter', 'unsupported_value', 'unknown_parameter', 'invalid_value', 'invalid_type', 'missing_required_parameter', 'invalid_request_error',
    'model_not_found', 'context_length_exceeded', 'string_above_max_length', 'array_above_max_length', 'invalid_api_key', 'insufficient_quota', 'rate_limit_exceeded',
    'billing_hard_limit_reached', 'content_filter', 'invalid_prompt', 'server_error', 'engine_overloaded',
]);
/** What a `param` path may start with, so it names one of the request fields we send ("tools[3].function.name" starts with tools). */
const PARAM_PATH = /^([a-z_]+)((?:\[\d{1,3}\])?(?:\.(?:function|name|type|parameters|content|role|arguments|description|items|properties|required|id|text|image_url|url|detail)(?:\[\d{1,3}\])?){0,4})$/;

// A mention of tool calls can also mean a bad schema or a particular combination of settings.
// Only an explicit lack of model support should tell the owner to change models.
export const NO_TOOLS_REFUSAL = 'model cannot use tools';
function lacksToolSupport(message: string): boolean {
    if (/reasoning_effort|\/v1\/responses|\bresponses api\b|\bschema\b|\bparallel\b|\btool_choice\b/i.test(message)) return false;
    return /\bno endpoints found that support tool use\b/i.test(message) ||
        /\b(?:does not|doesn't|cannot|can't) support (?:function tools|tools|tool use|tool calls?|tool calling|function calling)(?=[.!,:;]|\s*$)/i.test(message) ||
        /\b(?:tools?|tool use|tool calls?|tool calling|function calling) (?:is |are )?(?:not supported|unsupported)(?: (?:by|for|on) (?:this|the selected) model)?(?=[.!,:;]|\s*$)/i.test(message);
}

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
    'reasoning_effort', 'prompt_cache_key', 'presence_penalty', 'frequency_penalty', 'response_format', 'enable_thinking', 'verbosity', 'functions',
];
/** Ordinary words that are also fields we send: named only when the provider's own `param` says so, never from its sentence (a quoted message has them). */
const COMMON_FIELDS = ['messages', 'user', 'stop', 'store', 'seed', 'metadata', 'thinking'];
export const REFUSAL_REASON_MAX = 160;
/** The most of a provider's answer that is read: the fields we look for come near its start, and a huge answer is never scanned whole. */
const REFUSAL_INPUT_MAX = 8000;

/**
 * Why the provider turned a call down, in a fixed vocabulary, fit for a log line (a repeated 400 left no reason anywhere, 8 Dec). Provider text can
 * quote what it was sent, and an earlier rule keeps what a provider wrote out of logs, Sentry and PostHog (#1841), so none of its sentence is
 * copied. What goes out is only: which of a short list of kinds the text matched ("needs the Responses API", "a request field is refused", "too long
 * for the model"), which of the request fields WE send it named (`max_tokens`, `temperature`...; ordinary words like `user` or `stop` only from its
 * structured `param`), and that `param` and its `code`, each only when it is one of ours: a path that starts with a field we send, and a code from a
 * fixed list. A custom endpoint can write anything into those fields, so shape is not enough. Nothing from a message or a quote.
 */
export function refusalReason(errorText: string | undefined): string | undefined {
    if (!errorText) return undefined;
    const body = errorText.slice(0, REFUSAL_INPUT_MAX).replace(API_ERROR_PREFIX, '');
    // The provider's JSON: its own `error` object. Only its message and type are read for kinds and fields; `param` and `code` only from it, and
    // only when they are one of ours (below). Cut off at 200 characters it does not parse, and the whole text is read the same way.
    let text = body;
    let messageText: string | undefined;
    let structured: { param?: unknown; code?: unknown } = {};
    try {
        const data = JSON.parse(body);
        const error = data && typeof data === 'object' ? ((data as { error?: unknown }).error ?? data) : undefined;
        if (error && typeof error === 'object') {
            const { message, type, param, code } = error as Record<string, unknown>;
            if (typeof message === 'string') messageText = message;
            text = [message, type].filter((one): one is string => typeof one === 'string').join(' ');
            structured = { param, code };
        } else if (typeof error === 'string') text = error;
    } catch {
        structured = { param: /"param"\s*:\s*"([^"]{1,60})"/.exec(body)?.[1], code: /"code"\s*:\s*"([^"]{1,40})"/.exec(body)?.[1] };
    }
    const kinds = lacksToolSupport(messageText ?? text) ? [NO_TOOLS_REFUSAL] : REFUSAL_KINDS.filter(([pattern]) => pattern.test(text)).map(([, kind]) => kind);
    const fields = REQUEST_FIELDS.filter((field) => new RegExp(`(?<![A-Za-z0-9_])${field}(?![A-Za-z0-9_])`).test(text));
    const param = typeof structured.param === 'string' ? structured.param : undefined;
    const paramRoot = param ? PARAM_PATH.exec(param)?.[1] : undefined;
    const code = typeof structured.code === 'string' && KNOWN_CODES.has(structured.code) ? structured.code : undefined;
    if (paramRoot && COMMON_FIELDS.includes(paramRoot) && !fields.includes(paramRoot)) fields.push(paramRoot);
    const parts = [
        kinds.length ? kinds.join(' + ') : 'kind not recognised',
        ...(fields.length ? [`fields: ${fields.join(', ')}`] : []),
        // Array positions are the provider's digits: shown as [n]
        ...(param && paramRoot && (REQUEST_FIELDS.includes(paramRoot) || COMMON_FIELDS.includes(paramRoot)) ? [`param ${param.replace(/\[\d+\]/g, '[n]')}`] : []),
        ...(code ? [`code ${code}`] : []),
    ];
    const reason = parts.join('; ');
    return reason.length > REFUSAL_REASON_MAX ? `${reason.slice(0, REFUSAL_REASON_MAX - 1)}…` : reason;
}
