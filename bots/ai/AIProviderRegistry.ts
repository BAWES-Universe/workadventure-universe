/**
 * AI Provider Registry
 * 
 * Manages provider instances and routes requests to the correct provider
 */

import type { AIProvider } from './AIProvider';
import type { AIProviderConfig, AIStreamChunk, AIResponse } from './types';
import { LMStudioProvider } from './providers/LMStudioProvider';
import { OpenAIProvider } from './providers/OpenAIProvider';
import { AnthropicProvider } from './providers/AnthropicProvider';
import { withStepsAsText, type ReplySteps } from './replySteps';

export class AIProviderRegistry {
    private providers: Map<string, AIProvider> = new Map();

    /**
     * Register a provider instance
     */
    registerProvider(providerId: string, provider: AIProvider): void {
        this.providers.set(providerId, provider);
    }

    /**
     * Get provider instance by providerId
     */
    getProvider(providerId: string): AIProvider | null {
        return this.providers.get(providerId) || null;
    }

    /**
     * Get or create provider instance based on config
     */
    getOrCreateProvider(config: AIProviderConfig): AIProvider {
        // Check if provider already exists
        const existing = this.providers.get(config.providerId);
        if (existing) {
            return existing;
        }

        // Create new provider based on type
        let provider: AIProvider;

        switch (config.type) {
            case 'lmstudio':
                provider = new LMStudioProvider();
                break;
            case 'openai':
                provider = new OpenAIProvider();
                break;
            case 'anthropic':
                provider = new AnthropicProvider();
                break;
            case 'ultravox':
                // TODO: Implement UltravoxProvider
                throw new Error(`Provider type 'ultravox' not yet implemented`);
            case 'gpt-voice':
                // TODO: Implement GPTVoiceProvider
                throw new Error(`Provider type 'gpt-voice' not yet implemented`);
            default:
                throw new Error(`Unknown provider type: ${config.type}`);
        }

        // Register and return
        this.registerProvider(config.providerId, provider);
        return provider;
    }

    /**
     * Check whether the provider for the given config supports vision.
     */
    supportsVision(config: AIProviderConfig): boolean {
        return this.getOrCreateProvider(config).supportsVision(config);
    }

    /**
     * Generate streaming response
     */
    async *generateStream(
        providerId: string,
        systemPrompt: string,
        userMessage: string,
        config: AIProviderConfig,
        tools?: any[],
        signal?: AbortSignal,
        images?: string[],
        steps?: ReplySteps
    ): AsyncGenerator<AIStreamChunk> {
        const provider = this.getOrCreateProvider(config);

        if (!provider.isReady()) {
            throw new Error(`Provider ${providerId} is not ready`);
        }

        if (!provider.supportsStreaming()) {
            // A kept conversation has calls and results in it, which one message of text cannot carry
            if (steps?.conversation) throw new Error(`Provider ${providerId} cannot carry a conversation`);

            // Fallback to non-streaming, which takes one message: the reply's steps go in it as text
            const response = await provider.generate(systemPrompt, withStepsAsText(userMessage, steps), config, tools, signal, images);
            // Metadata (tokens/truncated/error) is attached ONLY to the done chunk —
            // consumers accumulate usage with += across chunks (e.g.
            // continueTruncatedResponse, follow-up rounds), so sharing the same
            // metadata object on both chunks would double-count token usage.
            yield {
                content: response.content,
                done: false,
            };
            yield {
                content: '',
                done: true,
                metadata: {
                    tokensUsed: response.tokensUsed,
                    ...(response.usage?.promptTokens !== undefined ? { promptTokens: response.usage.promptTokens } : {}),
                    ...(response.usage?.completionTokens !== undefined ? { completionTokens: response.usage.completionTokens } : {}),
                    ...(response.usage?.cachedPromptTokens !== undefined ? { cachedPromptTokens: response.usage.cachedPromptTokens } : {}),
                    ...(response.usage?.cacheWriteTokens !== undefined ? { cacheWriteTokens: response.usage.cacheWriteTokens } : {}),
                    ...(response.usage?.reasoningTokens !== undefined ? { reasoningTokens: response.usage.reasoningTokens } : {}),
                    ...(response.usage?.costUsd !== undefined ? { costUsd: response.usage.costUsd } : {}),
                    latency: response.latency,
                    error: response.error,
                    truncated: response.truncated,
                },
            };
            return;
        }

        // Use streaming
        for await (const chunk of provider.generateStream(systemPrompt, userMessage, config, tools, signal, images, steps)) {
            // Tell the caller what this call read from and wrote to the provider's cache, before it sees the chunk
            if (chunk.done && config.onCacheTokens && (chunk.metadata?.cacheReadTokens || chunk.metadata?.cacheWriteTokens)) {
                config.onCacheTokens(chunk.metadata.cacheReadTokens ?? 0, chunk.metadata.cacheWriteTokens ?? 0);
            }
            yield chunk;
        }
    }

    /**
     * Clear provider cache (useful for testing or reconfiguration)
     */
    clear(): void {
        this.providers.clear();
    }
}

