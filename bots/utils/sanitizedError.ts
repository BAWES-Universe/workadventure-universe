import { cleanSentryRequest } from "../../libs/shared-utils/src/SentryRequest";

/**
 * An error to report to Sentry without the words of the original: a new error with the given summary that keeps the
 * original's stack frames (file and line, never its message). The message of a failed tool call can quote what the
 * tool was given or answered with (an email, a file), so it must not be reported, but where it failed is still needed.
 */
export function sanitizedError(original: unknown, summary: string): Error {
    const safe = new Error(summary);
    const frames = framesOf(original);
    if (frames) safe.stack = `Error: ${summary}${frames}`;
    return safe;
}

/** The stack frames of an error without its message, or nothing when they cannot be told apart. */
function framesOf(original: unknown): string {
    const stack = original instanceof Error ? original.stack : undefined;
    // The stack starts with the error's name and message, which can run over several lines and can look like frames
    // themselves. Frames are kept only when that header is found whole, and only what follows it.
    const header = original instanceof Error ? (original.message ? `${original.name}: ${original.message}` : original.name) : '';
    const hasHeader = !!stack && header.length > 0 && stack.startsWith(header);
    const framesFrom = hasHeader ? stack.slice(header.length) : '';
    const firstFrame = framesFrom.search(/^\n\s+at /);
    return hasHeader && firstFrame === 0 ? framesFrom : '';
}

/**
 * The line a failed provider call leaves on its Sentry span: what kind of failure and the provider's status, never the
 * provider's words, which can quote the conversation (a message it refused, a tool argument it could not parse). Our
 * own timeout line has no outside words in it and is kept.
 */
export function providerFailureLine(error: unknown): string {
    const message = error instanceof Error ? error.message : '';
    if (/^\w+ request timeout after \d+ms$/.test(message)) return message;
    const status = /^\w+ API error: (\d{3})\b/.exec(message)?.[1];
    if (status) return `provider failed (${status})`;
    const name = error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(error.name) ? error.name : 'Error';
    return `provider failed (${name})`;
}

/** "OpenAI API error: 400" and everything a provider said after it. */
const PROVIDER_WORDS = /(\bAPI error:\s{0,4}\d{3})\b[\s\S]+/;

function cutProviderWords(holder: Record<string, unknown>, seen: Set<object>): void {
    seen.add(holder);
    for (const [key, value] of Object.entries(holder)) {
        // The SDK's own working notes are never sent
        if (key === 'sdkProcessingMetadata') continue;
        if (typeof value === 'string') {
            const cut = value.replace(PROVIDER_WORDS, '$1');
            if (cut !== value) holder[key] = cut;
        } else if (value !== null && typeof value === 'object' && !seen.has(value)) {
            cutProviderWords(value as Record<string, unknown>, seen);
        }
    }
}

/**
 * A provider's error keeps its status and loses its words wherever Sentry would send it: the thrown message has to stay
 * whole for the code that reads it, so it is cut here. It changes what it is given: hand it cleanSentryRequest's copy.
 */
export function withoutProviderWords<E extends object>(copy: E): E {
    cutProviderWords(copy as Record<string, unknown>, new Set());
    return copy;
}

/**
 * A log line is one text, so cutting a provider's words cuts the error's frames after them too. They are put back from
 * the error itself, which the line's parameters still hold.
 */
export function withProviderFrames<L extends { message?: unknown; attributes?: object }>(original: L, cut: L): L {
    for (const value of Object.values(original.attributes ?? {})) {
        if (value instanceof Error && PROVIDER_WORDS.test(value.message)) {
            const frames = framesOf(value);
            // They come from the original, so they go through the same rules as the line they join
            if (frames) cut.message = `${String(cut.message)}${cleanSentryRequest({ message: frames }).message}`;
        }
    }
    return cut;
}
