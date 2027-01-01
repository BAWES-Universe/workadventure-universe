/** A skill may affect consent for any action in this round, even a call listed before it. */
type Effect = 'skill' | 'read' | 'ordered' | 'report';
const READ_WORKERS = 4;

/**
 * Each input position owns one result. Only contiguous, independent reads can overlap.
 * The caller turns execution failures into normal tool replies, just like a denial.
 */
export async function runToolRound<Call, Result>(
    calls: readonly Call[],
    effect: (call: Call) => Effect,
    execute: (call: Call) => Promise<Result>,
    record: (ordinary: Result[]) => void
): Promise<Result[]> {
    const kinds = calls.map(effect);
    const answers: Result[] = new Array(calls.length);
    const ordinary: number[] = [];
    const reports: number[] = [];
    const work: number[] = [];
    const run = async (index: number) => {
        answers[index] = await execute(calls[index]);
    };
    for (const [index, kind] of kinds.entries()) {
        if (kind === 'report') {
            reports.push(index);
            continue;
        }
        ordinary.push(index);
        if (kind === 'skill') await run(index);
        else work.push(index);
    }

    let next = 0;
    while (next < work.length) {
        if (kinds[work[next]] !== 'read') {
            await run(work[next++]);
            continue;
        }
        let end = next + 1;
        while (end < work.length && kinds[work[end]] === 'read') end++;
        const worker = async () => {
            while (next < end) await run(work[next++]);
        };
        const count = Math.min(READ_WORKERS, end - next);
        await Promise.all(Array.from({ length: count }, worker));
    }

    // Reports can describe earlier work. No worker is retained while a report runs.
    record(ordinary.map((index) => answers[index]));
    for (const index of reports) await run(index);
    return answers;
}
