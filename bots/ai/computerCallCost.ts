/** What a call of a Brick's loop may cost, read before it goes out, so room for it is held from the person's computer allowance. */
import type { AIProviderConfig } from './types';
import { priceCall } from './pricing/costing';

export const CALL_COST_GUARDS = {
    /** The longest reply asked for when the provider has no setting of its own, and the most one may ever be. */
    defaultOutputTokens: 4096,
    maxOutputTokens: 32_768,
    /** Room held when the price of the model is unknown. */
    unpricedHoldMicros: 50_000,
    /** Characters per token, set low on purpose: the room held is an upper reading of the input. */
    charsPerToken: 3,
} as const;

const askedLimitOf = (body: Record<string, unknown>): number | undefined =>
    [body.max_completion_tokens, body.max_tokens].find((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);

/** The most the call may write: what was asked for, else the provider's setting, else the default, never above our setting or the guard. */
export function outputCapOf(body: Record<string, unknown>, config: AIProviderConfig): number {
    const asked = askedLimitOf(body);
    const setting = config.maxTokens > 0 ? config.maxTokens : null;
    // Never more than our own setting, so a limit asked for above it is lowered to it
    const base = asked !== undefined ? (setting !== null ? Math.min(asked, setting) : asked) : (setting ?? CALL_COST_GUARDS.defaultOutputTokens);
    return Math.min(Math.floor(base), CALL_COST_GUARDS.maxOutputTokens);
}

/**
 * The input of a call read in tokens, high on purpose: counted in bytes (UTF-8), not characters, so text that takes more than one byte a
 * character (Arabic, Chinese, emoji) is not read as a third of what it costs (audit F9).
 */
export function inputTokensOf(body: Record<string, unknown>): number {
    return Math.ceil((Buffer.byteLength(JSON.stringify(body.messages ?? [])) + Buffer.byteLength(JSON.stringify(body.tools ?? []))) / CALL_COST_GUARDS.charsPerToken);
}

/** Room for one call: its input read high, its longest allowed reply, at the price list's rates. A price nobody knows holds a fixed generous room. */
export function estimateCallMicros(body: Record<string, unknown>, config: AIProviderConfig, outputCap: number, at: Date): number {
    const inputTokens = inputTokensOf(body);
    const cost = priceCall({ config, usage: { inputTokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: outputCap, reasoningTokens: 0 }, at });
    return Math.max(1, cost.micros ?? CALL_COST_GUARDS.unpricedHoldMicros);
}
