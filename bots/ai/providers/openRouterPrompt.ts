import type { AIProviderConfig } from '../types';

// OpenRouter Chat Completions uses explicit block markers on these routes.
// https://openrouter.ai/docs/guides/best-practices/prompt-caching
// Exact slugs only. A snapshot, provider variant or router alias need not support the same hints.
const minimumTokens = new Map<string, number>([
    ['anthropic/claude-fable-5.1', 512],
    ['anthropic/claude-opus-5.6', 512],
    ['anthropic/claude-opus-5.5', 512],
    ['anthropic/claude-opus-5', 512],
    ['anthropic/claude-sonnet-5.6', 512],
    ['anthropic/claude-sonnet-5.5', 512],
    ['anthropic/claude-fable-5', 512],
    ['anthropic/claude-haiku-5.5', 512],
    ['anthropic/claude-opus-4.6', 4096],
    ['anthropic/claude-opus-4.5', 4096],
    ['anthropic/claude-haiku-4.5', 4096],
    ['anthropic/claude-opus-4.7', 2048],
    ['anthropic/claude-3.5-haiku', 2048],
    ['anthropic/claude-opus-4.8', 1024],
    ['anthropic/claude-sonnet-5', 1024],
    ['anthropic/claude-sonnet-4.6', 1024],
    ['anthropic/claude-sonnet-4.5', 1024],
    ['anthropic/claude-opus-4.1', 1024],
    ['anthropic/claude-opus-4', 1024],
    ['anthropic/claude-sonnet-4', 1024],
    // Alibaba's documented explicit routes, including the Alibaba-hosted DeepSeek model.
    ['deepseek/deepseek-v3.2', 1024],
    ['qwen/qwen3-max', 1024],
    ['qwen/qwen-plus', 1024],
    ['qwen/qwen3.6-plus', 1024],
    ['qwen/qwen3-coder-plus', 1024],
    ['qwen/qwen3-coder-flash', 1024],
]);

type SystemBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };

/** Mark one stable prefix. A changing room, conversation, files and clock stay after it. */
export function openRouterSystem(prompt: string, config: AIProviderConfig): string | SystemBlock[] {
    if (config.ownKey?.addressTyped || !/^https:\/\/openrouter\.ai\/api\/v1\/?$/.test(config.endpoint)) return prompt;
    const minimum = minimumTokens.get(config.model);
    const ends = config.promptCacheEnds;
    if (!minimum || !Array.isArray(ends) || !ends.length) return prompt;
    let last = 0;
    for (const end of ends) {
        if (!Number.isSafeInteger(end) || end <= last || end > prompt.length) return prompt;
        if (end < prompt.length && /[\uD800-\uDBFF]/.test(prompt[end - 1]) && /[\uDC00-\uDFFF]/.test(prompt[end])) return prompt;
        last = end;
    }
    // Same conservative estimate as the direct Claude path. Prefer the reusable instructions alone.
    const end = ends.find((offset) => offset >= minimum * 4);
    if (!end) return prompt;
    const blocks: SystemBlock[] = [{ type: 'text', text: prompt.slice(0, end), cache_control: { type: 'ephemeral' } }];
    if (end < prompt.length) blocks.push({ type: 'text', text: prompt.slice(end) });
    return blocks;
}
