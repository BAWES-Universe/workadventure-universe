import { describe, expect, it } from 'vitest';
import { compareAppTools } from '../scripts/compareAppTools';

describe('paired App tool measurements', () => {
    const request = { promptTokens: 100, cachedPromptTokens: 60 };
    const stable = { completed: true, requests: [request] };
    const deferred = { completed: false, requests: [{ promptTokens: 20, cachedPromptTokens: 0 }, request] };

    it('counts follow-ups, uncached prompt tokens and completion independently', () => {
        const result = compareAppTools([{ stable, deferred }]);
        expect(result.stable).toMatchObject({ tasks: 1, requests: 1, hits: 1, uncachedTokens: 40, completionRate: 1 });
        expect(result.deferred).toMatchObject({ tasks: 1, requests: 2, hitRate: 0.5, uncachedTokens: 60, completionRate: 0 });
    });
    it('rejects unpaired tasks, unknown cache counts and extra data', () => {
        for (const pairs of [[], [{ stable }], [{ stable, deferred, prompt: 'extra data' }],
            [{ stable, deferred: { completed: true, requests: [{ promptTokens: 40 }] } }],
            [{ stable, deferred: { completed: false, requests: [{ promptTokens: 10, cachedPromptTokens: 100 }] } }]]) {
            expect(() => compareAppTools(pairs as never)).toThrow();
        }
    });
});
