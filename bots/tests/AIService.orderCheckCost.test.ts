/** The order check's call is on the reply's cost like any other: one that was answered and then failed is not known, never free. */
import { describe, expect, it } from 'vitest';
import { AIService } from '../ai/AIService';
import { UsageLedger } from '../ai/pricing/ledger';

const config = { providerId: 'p', type: 'openai', name: 'B', model: 'deepseek-v4-flash', endpoint: 'https://api.deepseek.com/v1', temperature: 0.7, maxTokens: 512 };

async function asked(generate: () => Promise<unknown>) {
    const ledger = new UsageLedger();
    const self = { providerRegistry: { getOrCreateProvider: () => ({ generate }) } };
    const answer = await (AIService.prototype as any).askOrderCheck.call(self, 'prompt', { config, ledger });
    return { answer, cost: ledger.summary() };
}

describe('what an order check costs', () => {
    it('is not known when the provider answered and its answer was lost', async () => {
        const { answer, cost } = await asked(async () => ({ content: '', tokensUsed: 0, latency: 1, error: true, costUnknown: true }));
        expect(answer).toBe('unchecked');
        expect(cost).toMatchObject({ basis: 'unknown', micros: null });
    });

    it('is not known when the call threw after the provider had answered', async () => {
        const { answer, cost } = await asked(async () => {
            throw Object.assign(new Error('request timeout'), { costUnknown: true });
        });
        expect(answer).toBe('unchecked');
        expect(cost).toMatchObject({ basis: 'unknown', micros: null });
    });

    it('is nothing when the call failed before the provider answered', async () => {
        const { cost } = await asked(async () => ({ content: '', tokensUsed: 0, latency: 1, error: true }));
        expect(cost).toMatchObject({ basis: 'priced', micros: 0 });
    });
});
