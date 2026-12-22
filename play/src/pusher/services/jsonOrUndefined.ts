/**
 * The value of a JSON text, or undefined when it is not JSON. For text someone else wrote: the error JSON.parse throws quotes it,
 * and an error reported to Sentry must not.
 */
export function jsonOrUndefined(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}
