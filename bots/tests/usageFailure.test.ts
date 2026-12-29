import { describe, expect, it, vi } from 'vitest';
import { usageFailureOf } from '../ai/usageFailure';
import { AdminApiService } from '../server/AdminApiService';
import axios from 'axios';

describe('why a call failed, for the usage report', () => {
    it('names the cause from the status in a fixed word, with the model', () => {
        expect(usageFailureOf({ status: 401 }, 'gpt-4o')).toEqual({ errorReason: 'key_turned_down', model: 'gpt-4o' });
        expect(usageFailureOf({ status: 402 }, 'gpt-4o').errorReason).toBe('out_of_credit');
        expect(usageFailureOf({ status: 404 }, 'gpt-4o').errorReason).toBe('model_not_found');
        expect(usageFailureOf({ status: 429 }, 'gpt-4o').errorReason).toBe('busy');
        expect(usageFailureOf({ status: 400 }, 'gpt-4o').errorReason).toBe('model_refused');
        expect(usageFailureOf({ errorText: 'socket hang up' }, 'gpt-4o').errorReason).toBe('busy');
    });

    it('says too long when that is what the provider said', () => {
        expect(usageFailureOf({ status: 413 }, 'gpt-4o').errorReason).toBe('too_long');
        expect(usageFailureOf({ status: 400, tooLong: true }, 'gpt-4o').errorReason).toBe('too_long');
    });

    it('never guesses for a failure it knows nothing of', () => {
        expect(usageFailureOf(null, 'gpt-4o')).toEqual({ errorReason: 'other', model: 'gpt-4o' });
        expect(usageFailureOf({}, 'gpt-4o').errorReason).toBe('other');
    });

    it('leaves out a model that is really an address, and never copies the provider’s words', () => {
        const said = usageFailureOf({ status: 400, errorText: 'the message "my secret" was refused' }, 'https://user:pw@host/v1');
        expect(said).toEqual({ errorReason: 'model_refused' });
    });

    it('leaves out a path or a host typed where a model goes, and keeps real names', () => {
        for (const typed of ['/home/sara/model', 'api.example.com/v1', 'localhost:1234/v1', '10.0.0.4:8000', 'host.example.net:11434', 'sara@example.com', 'gsk_abcdEFGH1234567890', 'xai-abcdEFGH1234', 'hf_abcdEFGH', 'nvapi-abc', 'AKIAABCDEFGHIJKLMNOP', 'eyJhbGci.eyJzdWIi.abc', 'Zq8wK2mN5pR7tY4uB6vC9xD3', 'ollama:11434', 'my-server:11434/v1', 'api.example.de/v1', 'models.example.sa/llama', 'C:/Users/sara/model.gguf', 'home/sara/model.gguf', '3f2b8c1e-9d4a-4f6b-8a2e-1c5d7e9f0a3b', 'fw_3ZaBcDeFgHiJkLmNoPqRsT', 'AQ.Ab8RN6KabcdEFGH-1234_567', 'glpat-abcdEFGH', 'key-abc123DEF456', 'ollama.example.de', 'api.example.sa', 'llm.example.co.uk', 'fe80::1', 'gpt-internal:8/v1'])
            expect(usageFailureOf({ status: 401 }, typed)).toEqual({ errorReason: 'key_turned_down' });
        for (const name of ['gpt-4.1', 'meta-llama/Llama-3.1-8B-Instruct', 'us.anthropic.claude-3-5-sonnet-20241022-v2:0', 'llama3.1:70b', '@cf/meta/llama-3-8b-instruct', 'black-forest-labs/flux.1-dev', '~anthropic/claude-sonnet-latest', 'ft:gpt-4o-mini-2024-07-18:acme::AbC123', 'Qwen/Qwen2.5-72B-Instruct', 'deepseek-r1:14b', 'o3', 'groq/compound'])
            expect(usageFailureOf({ status: 401 }, name).model).toBe(name);
    });

    it('sends both when a call failed, and neither otherwise', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token');
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {} });
        const admin = new AdminApiService('http://orbit.test', 'admin-token');
        await admin.trackAIUsage({ botId: 'b', providerId: 'p', error: true, errorReason: 'busy', model: 'm' });
        // A follow-up that failed: the row still counts as a reply, and says why
        await admin.trackAIUsage({ botId: 'b', providerId: 'p', errorReason: 'busy', model: 'm' });
        await admin.trackAIUsage({ botId: 'b', providerId: 'p', model: 'm' });
        expect(post.mock.calls[0][1]).toMatchObject({ error: true, errorReason: 'busy', model: 'm' });
        expect(post.mock.calls[1][1]).toMatchObject({ error: false, errorReason: 'busy', model: 'm' });
        expect(post.mock.calls[2][1]).not.toHaveProperty('errorReason');
        expect(post.mock.calls[2][1]).not.toHaveProperty('model');
        post.mockRestore();
        vi.unstubAllEnvs();
    });
});
