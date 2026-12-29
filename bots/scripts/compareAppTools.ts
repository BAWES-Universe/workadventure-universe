/**
 * Offline comparison only. Each pair is the same task run under the same provider/model, grant, catalog and
 * cache warm-up, once with stable definitions and once with deferred loading. Supply aggregate counters only,
 * including every follow-up and tool-search request. No prompts, arguments, answers, identities or credentials.
 *
 * From bots: ts-node scripts/compareAppTools.ts < paired-runs.json
 * The live client stays on stable definitions. Missing provider cache counters cannot be interpreted as zero.
 */
import { readFileSync } from 'node:fs';

type RequestCounts = { promptTokens: number; cachedPromptTokens: number };
type Run = { requests: RequestCounts[]; completed: boolean };
type Pair = { stable: Run; deferred: Run };

function fields(value: unknown, expected: string[]): boolean {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === expected.length && expected.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function summary(runs: Run[]) {
    let requests = 0;
    let hits = 0;
    let uncachedTokens = 0;
    let completed = 0;
    for (const run of runs) {
        if (!fields(run, ['requests', 'completed']) || typeof run.completed !== 'boolean' ||
            !Array.isArray(run.requests) || !run.requests.length) throw new Error('Incomplete task measurement');
        if (run.completed) completed++;
        for (const row of run.requests) {
            if (!fields(row, ['promptTokens', 'cachedPromptTokens']) ||
                !Number.isSafeInteger(row.promptTokens) || !Number.isSafeInteger(row.cachedPromptTokens) ||
                row.promptTokens < 0 || row.cachedPromptTokens < 0 || row.cachedPromptTokens > row.promptTokens) {
                throw new Error('Missing or invalid provider counters');
            }
            requests++;
            if (row.cachedPromptTokens > 0) hits++;
            uncachedTokens += row.promptTokens - row.cachedPromptTokens;
        }
    }
    return { tasks: runs.length, requests, hits, hitRate: hits / requests, uncachedTokens, completed, completionRate: completed / runs.length };
}

export function compareAppTools(pairs: Pair[]) {
    if (!Array.isArray(pairs) || !pairs.length || pairs.some(pair => !fields(pair, ['stable', 'deferred']))) {
        throw new Error('Provide paired measurements');
    }
    return { stable: summary(pairs.map(pair => pair.stable)), deferred: summary(pairs.map(pair => pair.deferred)) };
}

if (require.main === module) {
    try {
        console.log(JSON.stringify(compareAppTools(JSON.parse(readFileSync(0, 'utf8'))), null, 2));
    } catch {
        console.error('Expected pairs of stable and deferred task counters only. Check the input and provider cache fields.');
        process.exitCode = 1;
    }
}
