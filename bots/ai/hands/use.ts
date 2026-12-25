/** Who a Brick's own work on its computer is for, and what the calls of one answer of it used. */
import { UsageLedger } from '../pricing/ledger';
import type { AIProviderConfig, AIStreamChunk } from '../types';

export interface HandsAsk {
    botId: string;
    /** The model the Brick is on, as its settings name it. */
    providerId: string;
    /** The person's Universe id; absent when it is not known. */
    asker?: string;
    isGuest?: boolean;
    roomUrl?: string;
}

export class HandsUse {
    readonly ledger = new UsageLedger();
    route?: { config: AIProviderConfig; source: 'provider' | 'universe-ai' | 'own-key'; ownKey: boolean; forOthers: boolean };
    tokensUsed = 0;
    promptTokens = 0;
    completionTokens = 0;
    cacheReadTokens = 0;
    cacheWriteTokens = 0;
    latency = 0;

    /** The call was stopped before the provider said what it used: its input, read at the price list's rate. */
    estimatedMicros?: number;
    cut = false;

    /** What the call came to, for the room it is counted in. */
    costMicros(): number {
        const priced = this.ledger.summary()?.micros ?? 0;
        return Math.max(1, priced || (this.cut ? (this.estimatedMicros ?? 0) : 0));
    }

    add(meta: AIStreamChunk['metadata']): void {
        this.tokensUsed += meta?.tokensUsed ?? 0;
        this.promptTokens += meta?.promptTokens ?? 0;
        this.completionTokens += meta?.completionTokens ?? 0;
        this.cacheReadTokens += meta?.cacheReadTokens ?? 0;
        this.cacheWriteTokens += meta?.cacheWriteTokens ?? 0;
    }
}
