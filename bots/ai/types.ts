/**
 * Type definitions for AI infrastructure
 */

import type { ToolStep, ToolStepResult } from './ToolSteps';

/** What a call has used so far, as far as its provider has said. */
export interface UsageSoFar {
    promptTokens?: number;
    cachedPromptTokens?: number;
    cacheWriteTokens?: number;
    /** Tool arguments written but not yet handed on as a call. */
    pendingText?: string;
}

/**
 * Provider configuration from Admin API
 */
export interface AIProviderConfig {
    providerId: string;
    name: string;
    type: 'lmstudio' | 'openai' | 'anthropic' | 'ultravox' | 'gpt-voice';
    enabled: boolean;
    endpoint: string;
    apiKeyEncrypted: string | null; // Encrypted API key (or null if not needed)
    model: string;
    temperature: number;
    maxTokens: number;
    supportsStreaming: boolean;
    supportsVision?: boolean | null; // null/undefined = auto (model-name regex), true = force vision, false = force text-only
    visionModel?: string | null; // model used when this provider describes images (vision fallback)
    defaultVision?: boolean; // preferred vision provider for bots whose main model is text-only
    settings?: Record<string, any>;
    /**
     * Set only for a provider that is a person's own key (#374). `addressTyped` means the person typed the address
     * (their own computer, or their own NIM), so every call to it goes through the address guard. `assignment` is the number of
     * the Brick's choice of key and model that Orbit served this answer for; the report of how the reply went names it back.
     */
    ownKey?: { addressTyped: boolean; assignment?: number; keyVersion?: string };
    /**
     * Where the part of the system prompt that stays the same from message to message ends, as character offsets into
     * the system prompt, in order. Only the Claude provider reads this (it marks those ends for Claude's cache); every
     * other provider ignores it, so their requests are unchanged.
     */
    promptCacheEnds?: number[];
    /** Called with the cache reads and writes of each finished call (only when there were any), so the caller can total a turn. */
    onCacheTokens?: (read: number, write: number) => void;
    /** Told what a streaming call has used while it runs, by a provider that knows before the end: kept for a call that is stopped. */
    onUsageSoFar?: (soFar: UsageSoFar) => void;
    /** The bot's limits (Orbit #666), when Orbit served them with the bot's credentials. */
    limits?: BotLimits;
}

/**
 * A bot's limits as Orbit serves them with its credentials (Orbit #666): set by a super admin for Universe AI, by a
 * key's owner for their key, lowered by the bot's editors. Each one is read with its recommended value as the fallback
 * (BOT_LIMIT_DEFAULTS), for an Orbit that does not send them yet.
 */
export interface BotLimits {
    replyTokens: number;
    /** Tool steps in one reply. */
    steps: number;
    /** Times a cut-off chat answer carries on by itself. */
    continuations: number;
    /** Earlier messages in the chat the bot reads before each reply. */
    messages: number;
    /** Characters it takes in from one web page or file. */
    readChars: number;
    /** Seconds it waits when its AI goes quiet. */
    waitSeconds: number;
    artifactBytes: number;
    /** 0 keeps every version. */
    artifactVersions: number;
    artifactSaveSeconds: number;
    /** Songs, images and videos one save may add to an artifact, in bytes (#1510); 0 lets none in. */
    artifactMediaBytes: number;
    /** "Say when nothing was saved". */
    guard: boolean;
    /** Files in chats (#1508): this person's newest files the bot sees before each reply. */
    recentFiles: number;
    /** Files found in one search. */
    findResults: number;
    /** Characters it reads from an earlier file at a time. */
    partChars: number;
    /** Characters of step results one reply keeps. */
    roomChars: number;
    /** Characters of a file's text Orbit keeps ("Text kept from a file"). */
    fileTextChars: number;
    /** The most a ZIP may unpack to, all of it and one file inside, as set on Orbit's Limits page; absent from an older Orbit. */
    zipTotalBytes?: number;
    zipFileBytes?: number;
    /** Orbit keeps files in bot chats: it served their limits, so it has the routes the file tools use. */
    files?: boolean;
}

/** The recommended limits, the same as Orbit's (lib/bot-limit-values.ts there). */
export const BOT_LIMIT_DEFAULTS: BotLimits = {
    replyTokens: 32000,
    steps: 30,
    continuations: 2,
    messages: 20,
    readChars: 50000,
    waitSeconds: 60,
    artifactBytes: 2 * 1024 * 1024,
    artifactVersions: 0,
    artifactSaveSeconds: 30,
    artifactMediaBytes: 50 * 1024 * 1024,
    guard: true,
    recentFiles: 5,
    findResults: 10,
    partChars: 8000,
    roomChars: 80000,
    fileTextChars: 2_000_000,
};

/** Limits where 0 means something: keep every version, never carry on by itself, no newest files in the prompt, no media
 * in a save. A 0 anywhere else (a save with no time limit) is broken. */
const ZERO_ALLOWED = new Set<keyof BotLimits>(['artifactVersions', 'continuations', 'recentFiles', 'artifactMediaBytes']);

/** The limits Orbit sent, each checked, with the recommended value for any that is missing or broken. */
export function readBotLimits(raw: unknown): BotLimits {
    const out: BotLimits = { ...BOT_LIMIT_DEFAULTS };
    if (!raw || typeof raw !== 'object') return out;
    const given = raw as Record<string, unknown>;
    for (const key of Object.keys(BOT_LIMIT_DEFAULTS) as (keyof BotLimits)[]) {
        const value = given[key];
        if (key === 'guard') {
            if (typeof value === 'boolean') out.guard = value;
        } else if (typeof value === 'number' && Number.isFinite(value) && (value > 0 || (value === 0 && ZERO_ALLOWED.has(key)))) {
            (out as unknown as Record<string, number>)[key] = value;
        }
    }
    // No value of our own here: an Orbit that does not send one leaves the file reader's in place
    for (const key of ['zipTotalBytes', 'zipFileBytes'] as const) {
        const value = given[key];
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[key] = value;
    }
    // An Orbit that keeps files in bot chats serves their limits; an older one doesn't, and the file tools stay out
    if (typeof given.findResults === 'number') out.files = true;
    return out;
}

/**
 * Tool call from AI
 */
export interface ToolCall {
    id: string;
    name: string;
    arguments: string; // JSON string
    /** What the provider put on the call and wants back with it: Gemini's `extra_content` holds the thought signature, and Gemini 3 refuses the next round without it. */
    extra?: Record<string, unknown>;
    /**
     * Set by a provider that knows a call has begun while its arguments are still being written (Claude's `content_block_start`):
     * it only names the call so the steps line can start now. It is never run or stored as a call; the complete call that follows
     * with the same id is. A broken stream therefore never leaves a half-written call behind.
     */
    began?: true;
}

/** A file written in parts, as far as it got: `done` of `total` parts. */
export interface DraftBuild {
    id: string;
    title: string;
    kind: 'app' | 'page' | 'markdown' | 'svg';
    done: number;
    total: number;
    state: 'building' | 'unfinished' | 'done';
}

/**
 * What a provider said a call used (#1173). Each figure is absent when the provider did not say. Cached, cache-write and
 * reasoning tokens are parts of the prompt and completion totals, not extra.
 */
export interface AIUsageDetail {
    promptTokens?: number;
    completionTokens?: number;
    cachedPromptTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
    costUsd?: number;
}

/**
 * Streaming response chunk
 */
/** A reply limit the person reached (#1159): no AI was called, and the caller shows them the fixed card instead. */
export interface ReplyLimitReached {
    limit: 'universe-ai' | 'guest' | 'guests' | 'bot';
    /** When the current window ends (ISO). */
    resetsAt: string;
    /** The person has no Universe AI replies allocated in a new window either. */
    noTime?: true;
    /** Which button the card shows: Sign in (guest), Ask the maker (member) or Use my AI key (maker). */
    who: 'guest' | 'member' | 'maker';
}

export interface AIStreamChunk {
    /** A direct message's Reconnect card for the people who manage the bot (#1819): sent once before the reply. */
    toolSignIn?: import('../mcp/ToolSignInCard').ToolSignInCard;
    /** Whoever sends that card says how it went: a card that did not get out is shown again at the next reply. */
    toolSignInDelivery?: import('../mcp/ToolSignInCard').ToolSignInDelivery;
    /** The turn read a file review's notes (start/finish/read): the reply is only sent where the person is still alone with the Brick. */
    usedReviewNotes?: boolean;
    /** A direct message's GitHub card for the Brick's owner (GitHub said no, permission card 7 Dec 2026): sent after the reply. */
    githubAccess?: import('../mcp/GitHubAccessCard').GitHubAccessCard;
    /**
     * A reply written again (a retry) ran a round that asked GitHub (callsGitHub): sent once the round ran, after its GitHub card if any.
     * A round the step limit dropped, or one of other tools only, never sends it, so neither a reset nor another tool clears a card.
     */
    gitHubRan?: boolean;
    content: string; // Token content (empty string if done)
    done: boolean; // Whether this is the final chunk
    /** Set on the only chunk of a reply stopped by a reply limit (#1159). */
    replyLimit?: ReplyLimitReached;
    reset?: boolean; // If true, frontend should clear current stream content before processing this chunk
    toolNames?: string[]; // Names of tools being called (for status display in the new bubble)
    /**
     * The calls this reset starts, in plain words, for the steps line of a direct message (#1545). Also sent alone,
     * without `reset`, when calls begin: their name is known and their arguments are still coming in.
     */
    toolSteps?: ToolStep[];
    /** How far a file written in parts has got (#2346): after each part, and once when it is saved or left unfinished. */
    build?: DraftBuild;
    /** The model is thinking: sent when its provider first says so in a call, never with what it thinks. */
    thinking?: true;
    /** How the calls of the last round ended: sent once they ran, before the bot carries on. */
    toolStepResults?: ToolStepResult[];
    toolCalls?: ToolCall[]; // Tool calls requested by AI
    /** On the done chunk: the model's reasoning for this call, when its provider streams it (DeepSeek thinking). It goes back with the reply's steps. */
    reasoning?: string;
    metadata?: {
        tokensUsed?: number;
        promptTokens?: number;
        /** Prompt tokens the provider served from its cache (a subset of promptTokens). Undefined when the provider does not report it. */
        cachedPromptTokens?: number;
        /** Prompt tokens the provider wrote to its cache on this call (a subset of promptTokens). Undefined when it does not say. */
        cacheWriteTokens?: number;
        completionTokens?: number;
        /** Part of promptTokens that was read from the provider's cache, and part that was written to it (Claude only for now). */
        cacheReadTokens?: number;
        /** Reasoning tokens inside completionTokens. Undefined when the provider does not say. */
        reasoningTokens?: number;
        /** What the provider charged for this call, in dollars (OpenRouter sends it). Undefined when it does not say. */
        costUsd?: number;
        latency?: number;
        durationSeconds?: number; // For voice AI
        error?: boolean;
        /** The call was stopped from outside (a stop or a correction) before it said what it used; its cost is estimated. */
        cancelled?: boolean;
        /** Why the provider refused, in fixed words only (refusalReason), read from the WHOLE error before the log line's 200-character cut. */
        refusal?: string;
        errorStatus?: number; // HTTP status the provider answered with when the call failed (401/403 = the key was rejected)
        truncated?: boolean; // true when the provider hit finish_reason='length' (max_tokens cap)
        /** The provider turned the call down as longer than the model takes (its context window). */
        tooLong?: boolean;
        /** The tokens the model takes and was asked, when the "too long" error says both. */
        context?: { limit: number; asked: number };
        /** Why the provider ended the call ('stop', 'length', 'tool_calls', ...), when it said. */
        finishReason?: string;
        /** A streamed reply the model finished the ordinary way (see endedWhole). False: nothing is written from its tool calls. */
        whole?: boolean;
        /** The stream was closed the ordinary way but the provider never said why: a call is written only if its arguments read as they came. */
        noReason?: boolean;
        /** What the provider said when the call failed, short and without logins (see providerErrorText). */
        errorText?: string;
        // MultiPromptAIService analysis metadata
        analysis?: {
            tokensUsed: number;
            inputMessage: string;
            responseContent: string;
            rawResponse: string;
        };
        summarization?: {
            tokensUsed: number;
            preSummaryInput: string;
            responseContent: string;
            rawResponse: string;
        };
        analysisTokens?: number;
        summarizationTokens?: number;
        responseTokens?: number;
    };
}

/**
 * Non-streaming response (fallback)
 */
export interface AIResponse {
    content: string;
    tokensUsed: number;
    /** The split of tokensUsed and what the provider said about caching, reasoning and cost. Absent when the provider gave none. */
    usage?: AIUsageDetail;
    latency: number;
    error?: boolean;
    truncated?: boolean; // true when the provider hit finish_reason='length' (max_tokens cap)
}

/**
 * Usage tracking data
 */
export interface AIUsageMetadata {
    tokensUsed?: number;
    promptTokens?: number;
    completionTokens?: number;
    /** Part of promptTokens read from / written to the provider's cache (both are inside promptTokens, not on top of it). */
    cacheReadTokens?: number;
    /** Parts of promptTokens the provider read from / wrote to its cache, and of completionTokens spent reasoning. */
    cachedPromptTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
    apiCalls?: number;
    latency?: number;
    durationSeconds?: number; // For voice AI
    cost?: number;
    error?: boolean;
}

/**
 * AI-detected emotion data from response
 */
export interface AIEmotionData {
    personSentiment: number;       // -100 to 100
    isInsult: boolean;             // Whether the message was an insult
    insultSeverity: number;        // 1-10 if insult, 0 otherwise
    context: 'sarcastic' | 'joking' | 'sincere' | 'frustrated' | 'angry' | 'neutral' | string;
    /** Several people are in the bubble and this person told the bot they are done talking with it (#1670). Only ever true. */
    doneTalking?: boolean;
}

/**
 * Parsed AI response with emotion data extracted
 */
export interface ParsedAIResponse {
    cleanedResponse: string;       // Response text with emotion block removed
    emotions: AIEmotionData | null; // Parsed emotion data, null if not found
}
