/** How many of a message's files go to the uploader at once: it takes only so much from one person at a time. */
const AT_ONCE = 3;

/** Like `Promise.allSettled` over `send`, with only a few under way at a time. The answers keep the files' order. */
export async function fewAtATime<T, R>(items: readonly T[], send: (item: T) => Promise<R>) {
    const results = new Array<PromiseSettledResult<R>>(items.length);
    let next = 0;
    const run = async () => {
        while (next < items.length) {
            const at = next++;
            // One after another within each of the few.
            // eslint-disable-next-line no-await-in-loop
            [results[at]] = await Promise.allSettled([send(items[at])]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, run));
    return results;
}
