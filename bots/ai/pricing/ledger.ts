/**
 * What a whole reply cost (#1173). A reply can make several calls to the provider (the first answer, a follow-up after a
 * tool, a continuation after a cut-off); each is priced as it finishes, at its own time and with its own context size,
 * and the ledger adds them up.
 */
import { countTokens } from 'gpt-tokenizer';
import { priceCall, type PricedConfig } from './costing';
import { emptyUsage, type CallCost, type CallUsage, type CostBasis } from './types';

/** What the provider sent on the last chunk of a call. Cached, cache-write and reasoning tokens are parts of the prompt and completion totals. */
export interface CallMetadata {
    tokensUsed?: number;
    promptTokens?: number;
    completionTokens?: number;
    cachedPromptTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
    costUsd?: number;
    error?: boolean;
}

const within = (value: number | undefined, max: number): number => Math.min(Math.max(value ?? 0, 0), max);

/** Splits a call's totals into parts that never overlap. Null when the provider gave no split, so nothing can be priced from it. */
export function usageFromMetadata(metadata: CallMetadata | undefined): CallUsage | null {
    const prompt = metadata?.promptTokens ?? 0;
    const completion = metadata?.completionTokens ?? 0;
    if (prompt <= 0 && completion <= 0) return null;
    const cachedTokens = within(metadata?.cachedPromptTokens, prompt);
    const cacheWriteTokens = within(metadata?.cacheWriteTokens, prompt - cachedTokens);
    const reasoningTokens = within(metadata?.reasoningTokens, completion);
    return {
        inputTokens: prompt - cachedTokens - cacheWriteTokens,
        cachedTokens,
        cacheWriteTokens,
        outputTokens: completion - reasoningTokens,
        reasoningTokens,
    };
}

/** Counts nobody gave: they read as missing (not as zero) to the pricing. */
const NO_COUNTS: CallUsage = { inputTokens: NaN, cachedTokens: NaN, cacheWriteTokens: NaN, outputTokens: NaN, reasoningTokens: NaN };

/** Prices one finished call from what its last chunk said. */
export function priceMetadata(config: PricedConfig, metadata: CallMetadata | undefined, at: Date): { cost: CallCost; usage: CallUsage } {
    const split = usageFromMetadata(metadata);
    const usage = split ?? emptyUsage();
    // Priced from the split when there is one; an own computer is free and a cost the provider reported stands, with or without it
    if (split || config.type === 'lmstudio' || typeof metadata?.costUsd === 'number') {
        // With no split the counts are not zero, they are not known: a rate per token must not turn a cost the provider reported into a free call
        return { cost: priceCall({ config, usage: split ?? NO_COUNTS, at, reportedCostUsd: metadata?.costUsd }), usage };
    }
    // A call that failed before it said what it used was not billed
    if (metadata?.error) return { cost: { basis: 'priced', micros: 0, source: null, version: null }, usage };
    // One that finished without a split of input and output cannot be priced: that is unknown, not zero
    return { cost: { basis: 'unknown', micros: null, source: null, version: null, reason: 'the provider did not say what the call used' }, usage };
}

/**
 * Tokens in a text, counted with OpenAI's published o200k_base tokenizer: each provider's own differs, but this counts Arabic
 * and other scripts far closer than a fixed number of characters to a token. Only for a call whose provider never said what
 * it used. A special token somebody typed is counted like any other text, never refused.
 */
function tokensIn(text: string): number {
    return countTokens(text, { disallowedSpecial: new Set<string>() });
}

/** Whether a finished call said anything about what it used: a split of tokens, or its own figure for the cost. */
export function hasFigure(metadata: CallMetadata | undefined): boolean {
    return usageFromMetadata(metadata) !== null || typeof metadata?.costUsd === 'number';
}

/**
 * A call that was stopped before the provider said what it used (the person stopped the reply). It was still paid for, so it
 * is priced from the text of what was sent and of what had come back, and marked `estimated`. A price nobody knows stays
 * unknown and a model on someone's own computer stays a real zero. Where the provider had already said what the input was
 * (and how much of it came from the cache), that is used in place of the length. Pictures are not in a figure worked out here.
 */
export function estimateStoppedCall(config: PricedConfig, sent: readonly string[], received: string, at: Date, soFar?: CallMetadata): { cost: CallCost; usage: CallUsage; counted: true } {
    const input = usageFromMetadata(soFar) ?? { ...emptyUsage(), inputTokens: sent.reduce((sum, text) => sum + tokensIn(text), 0) };
    const usage = { ...input, outputTokens: tokensIn(received) };
    const cost = priceCall({ config, usage, at });
    return { cost: cost.basis === 'priced' || cost.basis === 'override' ? { ...cost, basis: 'estimated' } : cost, usage, counted: true };
}

/** What a reply cost in all: the figures Orbit keeps on a usage row. */
export interface TurnCost {
    basis: CostBasis;
    /** Millionths of a dollar. Null exactly when the basis is `unknown`. */
    micros: number | null;
    source: string | null;
    version: string | null;
    usage: CallUsage;
    /** Set when some of the tokens were counted from text (a stopped call), whatever the cost's basis is. */
    counted?: boolean;
}

/** How a call to the provider ended: a reply whose last call failed left the person without a full answer (#1498). */
export interface CallOutcome {
    failed: boolean;
    status?: number;
    /** What the provider said, already short and without logins (providerErrorText). */
    errorText?: string;
    /** Why the provider refused, in fixed words only (refusalReason), read from the whole error before errorText was cut. */
    refusal?: string;
    /** The provider turned the call down as longer than the model takes. */
    tooLong?: boolean;
}

export class UsageLedger {
    private readonly calls: Array<{ cost: CallCost; usage: CallUsage; counted?: boolean }> = [];
    private last: CallOutcome | null = null;
    private answerKept = false;
    /** The tokens of cut-off calls that nobody could price: in the reply's counts, not in its cost. */
    private readonly leftOut: CallUsage[] = [];

    add(entry: { cost: CallCost; usage: CallUsage; counted?: boolean }): void {
        this.calls.push(entry);
    }

    /** Every call of the reply passes through the ledger, so it also keeps how the latest one ended. */
    noteOutcome(outcome: CallOutcome): void {
        this.last = outcome;
        this.answerKept = false;
    }

    /** A cut-off call that nobody could price is not in the cost, which makes the cost an estimate. Its tokens still count. */
    leftOneOut(usage: CallUsage): void {
        this.leftOut.push(usage);
    }

    /** The latest call was only finishing an answer the person already has, and failed: the answer stands. */
    keepAnswer(): void {
        this.answerKept = true;
    }

    /** Whether the latest call failed and left the person without an answer. */
    leftUnanswered(): boolean {
        return this.last?.failed === true && !this.answerKept;
    }

    /** Null when no call has ended yet. */
    lastOutcome(): CallOutcome | null {
        return this.last;
    }

    /** Null when no call has finished yet. */
    summary(): TurnCost | null {
        if (this.calls.length === 0) return null;
        const usage = emptyUsage();
        for (const used of [...this.calls.map((call) => call.usage), ...this.leftOut]) {
            usage.inputTokens += used.inputTokens;
            usage.cachedTokens += used.cachedTokens;
            usage.cacheWriteTokens += used.cacheWriteTokens;
            usage.outputTokens += used.outputTokens;
            usage.reasoningTokens += used.reasoningTokens;
        }
        const costs = this.calls.map((call) => call.cost);
        const counted = this.leftOut.length > 0 || this.calls.some((call) => call.counted) ? { counted: true } : {};
        // One call nobody can price makes the reply's cost unknown: a total that leaves a call out would be a guess
        if (costs.some((cost) => cost.basis === 'unknown')) {
            return { basis: 'unknown', micros: null, source: firstOf(costs, 'source'), version: joined(costs), usage, ...counted };
        }
        // One estimated call, or one left out, makes the whole total an estimate
        const basis: CostBasis = this.leftOut.length > 0 || costs.some((cost) => cost.basis === 'estimated')
            ? 'estimated'
            : costs.every((cost) => cost.basis === costs[0].basis) ? costs[0].basis : 'priced';
        return {
            basis,
            micros: costs.reduce((sum, cost) => sum + (cost.micros ?? 0), 0),
            source: firstOf(costs, 'source'),
            version: joined(costs),
            usage,
            ...counted,
        };
    }
}

function firstOf(costs: CallCost[], key: 'source' | 'version'): string | null {
    return costs.find((cost) => cost[key])?.[key] ?? null;
}

/** The versions the calls were priced at, once each: two when a reply crossed from off-peak into peak. */
function joined(costs: CallCost[]): string | null {
    const versions = [...new Set(costs.map((cost) => cost.version).filter((version): version is string => Boolean(version)))];
    return versions.length ? versions.join(',') : null;
}
