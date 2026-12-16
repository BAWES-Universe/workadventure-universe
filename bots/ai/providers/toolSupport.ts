import type { AIProviderConfig } from '../types';

// Match a model capability, never a rejected schema, tool choice, reasoning mode or outage.
function lacksTools(status: number, text: string): boolean {
    if (status !== 400 && status !== 404 && status !== 422) return false;
    let words = text;
    try {
        const data = JSON.parse(text);
        words = data?.error?.message ?? data?.message ?? data?.detail ?? data?.error;
        if (typeof words !== 'string') return false;
    } catch {
        // Plain-text server error.
    }
    if (/^no endpoints found that support tool use(?:[.!]|$)/i.test(words.trim())) return true;
    if (status === 404) return false;
    return /(?:\b(?:does not|doesn't) support (?:tools|tool calling|tool use|function calling)|^(?:tools|tool calling|tool use|function calling) (?:is|are) not supported(?: (?:by|for|on) (?:this|the) model)?)[.!]?$/i.test(words.trim());
}

// Models with the same name on two people's routers can have different endpoints available.
const chatOnly = new Set<string>();
const keyOf = (config: AIProviderConfig, endpoint: string) =>
    JSON.stringify([config.type, config.providerId, endpoint, config.model]);

export function chatOnlyModel(config: AIProviderConfig, endpoint: string): boolean {
    return chatOnly.has(keyOf(config, endpoint));
}

/** Only the first request with tools can teach this. Never strip a tool round already in progress. */
export function withoutUnsupportedTools(
    config: AIProviderConfig,
    endpoint: string,
    sent: Record<string, any>,
    status: number,
    text: string
): Record<string, any> | undefined {
    if (!sent.tools?.length || !lacksTools(status, text) || sent.messages.some((m: { role: string }) => m.role === 'tool')) return undefined;
    chatOnly.add(keyOf(config, endpoint));
    const retry = { ...sent };
    delete retry.tools;
    delete retry.tool_choice;
    return retry;
}
