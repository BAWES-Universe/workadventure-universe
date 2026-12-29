/**
 * Waits for a step of shutting down no longer than `ms`: one that hangs must not take the time of the steps after it,
 * above all the last save of memory. A step that fails still fails.
 */
export async function noLongerThan<T>(ms: number, what: string, work: T | Promise<T>): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            console.warn(`[BotServer] Not waiting any longer for ${what} at shutdown`);
            resolve(undefined);
        }, ms);
    });
    try {
        return await Promise.race([work, late]);
    } finally {
        clearTimeout(timer);
    }
}
