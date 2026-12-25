import { groupOf, variants, type Clip, type Split, type Trace, type Variant, type Route } from './corpus.ts';
import { replay, type Observation } from './replay.ts';

export type Run = (clip: Clip, variant: Variant, trace: Trace) => Promise<Observation>;

function fraction(count: number, total: number) {
    return { count, total, rate: total ? count / total : null };
}

interface Entry extends Observation { prompt: boolean; ms: number }
function summarize(rows: Entry[]) {
    const prompts = rows.filter(r => r.prompt);
    const side = rows.filter(r => !r.prompt);
    const timings = rows.flatMap(r => r.delayMs === undefined ? [] : [r.delayMs]).sort((a, b) => a - b);
    const hours = rows.reduce((n, r) => n + r.ms, 0) / 3_600_000;
    const cost = rows.every(r => r.usage?.length)
        ? rows.reduce((n, r) => n + r.usage!.reduce((sum, u) => sum + u.units * u.usdPerUnit, 0), 0)
        : null;
    return {
        clips: rows.length,
        // Count affected clips once regardless of the number of partial replacements.
        wrongPreview: fraction(rows.filter(r => r.wrongPreview).length, rows.filter(r => r.preview).length),
        wrongFinal: fraction(rows.filter(r => r.wrongFinal).length, rows.filter(r => r.final).length),
        sidePublished: fraction(side.filter(r => r.published).length, side.length),
        sideAnswered: fraction(side.filter(r => r.answered).length, side.filter(r => r.answered !== undefined).length),
        sideAnswerUnknown: side.filter(r => r.answered === undefined).length,
        promptSent: fraction(prompts.filter(r => r.published).length, prompts.length),
        promptReviewed: fraction(prompts.filter(r => r.review).length, prompts.length),
        promptLost: fraction(prompts.filter(r => !r.published && !r.review).length, prompts.length),
        endToEndMs: {
            measured: timings.length,
            median: timings[Math.ceil(timings.length / 2) - 1] ?? null,
            p95: timings[Math.ceil(timings.length * 0.95) - 1] ?? null,
        },
        listeningHours: hours,
        usdPerListeningHour: cost !== null && hours ? cost / hours : null,
    };
}

// Only fixed labels and aggregate numbers cross this boundary. Never group by a free-form
// filename, scenario, route response, participant or session identifier.
export async function score(clips: Clip[], split: Split, route: Route, run: Run = replay) {
    const results = [];
    for (const variant of variants) {
        const groups = new Map<ReturnType<typeof groupOf>, Entry[]>();
        for (const clip of clips) {
            if (clip.sample.split !== split) continue;
            const trace = clip.sample.traces[variant];
            if (!trace) continue;
            const group = groupOf(clip.sample);
            const rows = groups.get(group) ?? [];
            const observed = await run(clip, variant, trace);
            rows.push({ ...observed, prompt: clip.sample.recipient === 'brick', ms: clip.pcm.length / 16 });
            groups.set(group, rows);
        }
        for (const [group, rows] of groups) results.push({ split, route, variant, group, ...summarize(rows) });
    }
    return results;
}
