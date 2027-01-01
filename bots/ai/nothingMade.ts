/**
 * Which failed making surely made nothing. Only those give their yes back to be used once more (ai/MakeAskTool): a call that
 * may have been made and paid for, such as one that timed out, is never made again.
 */
const NOTHING_MADE = new WeakSet<object>();

/** Marks a maker's own failure that happened before anything could be made. The model reads the same result either way. */
export function nothingMade<T extends object>(result: T): T {
    NOTHING_MADE.add(result);
    return result;
}

export function surelyMadeNothing(result: unknown): boolean {
    if (!result || typeof result !== 'object') return false;
    if (NOTHING_MADE.has(result)) return true;
    const { outcome, reason } = result as { outcome?: unknown; reason?: unknown };
    // Refused before it was sent, or said by the App itself to have made nothing
    if (outcome === 'not_sent' || outcome === 'failed') return true;
    // make_file's own word for a file it turned down or that the chat did not take
    return reason === 'invalid' || reason === 'too_big' || reason === 'not_sent';
}
