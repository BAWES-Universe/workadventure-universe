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
    route?: { config: AIProviderConfig; ownKey: boolean; forOthers: boolean };
    tokensUsed = 0;
    promptTokens = 0;
    completionTokens = 0;
    cacheReadTokens = 0;
    cacheWriteTokens = 0;
    latency = 0;

    add(meta: AIStreamChunk['metadata']): void {
        this.tokensUsed += meta?.tokensUsed ?? 0;
        this.promptTokens += meta?.promptTokens ?? 0;
        this.completionTokens += meta?.completionTokens ?? 0;
        this.cacheReadTokens += meta?.cacheReadTokens ?? 0;
        this.cacheWriteTokens += meta?.cacheWriteTokens ?? 0;
    }
}
