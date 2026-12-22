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
        expect(usageFailureOf({ status: 413 }, 'm').errorReason).toBe('too_long');
        expect(usageFailureOf({ status: 400, tooLong: true }, 'm').errorReason).toBe('too_long');
    });

    it('never guesses for a failure it knows nothing of', () => {
        expect(usageFailureOf(null, 'm')).toEqual({ errorReason: 'other', model: 'm' });
        expect(usageFailureOf({}, 'm').errorReason).toBe('other');
    });

    it('leaves out a model that is really an address, and never copies the provider’s words', () => {
        const said = usageFailureOf({ status: 400, errorText: 'the message "my secret" was refused' }, 'https://user:pw@host/v1');
        expect(said).toEqual({ errorReason: 'model_refused' });
    });

    it('sends both with a failed row only', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token');
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {} });
        const admin = new AdminApiService('http://orbit.test', 'admin-token');
        await admin.trackAIUsage({ botId: 'b', providerId: 'p', error: true, errorReason: 'busy', model: 'm' });
        await admin.trackAIUsage({ botId: 'b', providerId: 'p', errorReason: 'busy', model: 'm' });
        expect(post.mock.calls[0][1]).toMatchObject({ error: true, errorReason: 'busy', model: 'm' });
        expect(post.mock.calls[1][1]).not.toHaveProperty('errorReason');
        expect(post.mock.calls[1][1]).not.toHaveProperty('model');
        post.mockRestore();
        vi.unstubAllEnvs();
    });
});
