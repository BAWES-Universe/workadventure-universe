/**
 * Gemini 3 and later want back, with a tool call, the "thought signature" they sent with it, or they refuse the next call
 * of the loop with a 400. In the OpenAI shape it is `extra_content.google.thought_signature` on the call. The rest of the
 * bot server keeps a call as its id, name and arguments, so the signature is remembered here by the call's id and put back
 * when that call is sent again. https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
 */
import type { AIProviderConfig } from '../types';

/** What Google documents for a call whose signature we do not have (another model made it, or this server restarted). */
export const NO_SIGNATURE = 'skip_thought_signature_validator';
const MOST_KEPT = 2000;

const kept = new Map<string, string>();

function isGoogle(endpoint: string | undefined): boolean {
    try {
        const host = new URL(endpoint ?? '').hostname;
        return host === 'generativelanguage.googleapis.com' || host === 'aiplatform.googleapis.com' || host.endsWith('-aiplatform.googleapis.com') || host.endsWith('.aiplatform.googleapis.com');
    } catch {
        return false;
    }
}

const keyOf = (config: AIProviderConfig, id: string): string => JSON.stringify([config.providerId, config.endpoint, config.model, id]);

/** Keeps the signatures that came with these streamed tool calls. */
export function keepThoughtSignatures(calls: readonly any[], config: AIProviderConfig): void {
    if (!isGoogle(config.endpoint)) return;
    for (const call of calls) {
        const signature = call?.extra_content?.google?.thought_signature;
        if (typeof signature !== 'string' || !call.id) continue;
        const key = keyOf(config, call.id);
        const before = kept.get(key);
        kept.delete(key);
        // One id for two different calls cannot be told apart: neither signature is sent
        kept.set(key, before !== undefined && before !== signature ? NO_SIGNATURE : signature);
        if (kept.size > MOST_KEPT) kept.delete(kept.keys().next().value as string);
    }
}

/** The messages with each step's signature back on its calls. Anything but Google gets the messages as they are. */
export function withThoughtSignatures<T extends Record<string, any>>(messages: T[], config: AIProviderConfig): T[] {
    if (!isGoogle(config.endpoint)) return messages;
    return messages.map((message) => {
        if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) return message;
        return {
            ...message,
            tool_calls: message.tool_calls.map((call: any, index: number) => {
                // Google signs the first call of a step, so only that one must carry something
                const signature = kept.get(keyOf(config, call.id)) ?? (index === 0 ? NO_SIGNATURE : undefined);
                return signature ? { ...call, extra_content: { google: { thought_signature: signature } } } : call;
            }),
        };
    });
}
