import { externalClips, routes, type Route } from './corpus.ts';
import { syntheticClips } from './fixtures.ts';
import { fakeDecision, replay } from './replay.ts';
import { score } from './score.ts';

async function main() {
    const [split = 'held-out', route = 'fake', manifest, adapter, model, decisionModel, ...extra] = process.argv.slice(2);
    if (extra.length || !routes.includes(route as Route) || (split !== 'tune' && split !== 'held-out')) throw new Error('arguments');
    if (!manifest && route !== 'fake' && route !== 'baseline') throw new Error('requires_measurements');
    if (manifest && (!adapter || !model || !decisionModel)) throw new Error('requires_source');
    const clips = manifest ? externalClips(manifest, split, { adapter, model, route: route as Route, decisionModel })
        : syntheticClips().filter(c => c.sample.split === split);
    const results = await score(clips, split, route as Route, (clip, variant, trace) =>
        replay(clip, variant, trace, route === 'baseline' ? {} : { needsDecision: true, decide: trace.decision && fakeDecision(trace.decision) })
    );
    process.stdout.write(JSON.stringify({ mode: manifest ? 'offline-traces' : 'synthetic-only', results }, null, 2) + '\n');
}

main().catch(() => {
    // Parser errors, paths and provider failures may quote private material.
    process.stderr.write('voice_eval_failed\n');
    process.exitCode = 1;
});
