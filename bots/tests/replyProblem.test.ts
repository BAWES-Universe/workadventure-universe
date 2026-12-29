import { describe, it, expect } from 'vitest';
import { replyProblem, refusalReason, NO_TOOLS_REFUSAL } from '../ai/replyProblem';
import { providerErrorText } from '../ai/providers/ownKeyHttp';

const quiet = { error: false, answered: false, outputTokens: 0, reasoningTokens: 0 };

describe('replyProblem (#1498)', () => {
    it('says nothing about a reply that has an answer', () => {
        expect(replyProblem({ ...quiet, answered: true, outputTokens: 120 })).toBeUndefined();
    });

    it('names a reply that spent the whole limit on thinking', () => {
        expect(replyProblem({ ...quiet, finishReason: 'length', outputTokens: 4000, reasoningTokens: 4000, maxTokens: 4000 })).toBe(
            'no words and no tool call: it reached the longest reply, 4000 tokens used of 4000 allowed, 4000 on thinking'
        );
    });

    it('names an empty reply that simply stopped', () => {
        expect(replyProblem({ ...quiet, finishReason: 'stop' })).toBe('no words and no tool call: it stopped (stop), 0 tokens used, 0 on thinking');
        expect(replyProblem(quiet)).toContain('no reason given');
    });

    it('does not copy a finish reason it does not know', () => {
        expect(replyProblem({ ...quiet, finishReason: 'Bearer abc123 please call 555-0100' })).toBe(
            'no words and no tool call: it stopped (an unrecognised reason), 0 tokens used, 0 on thinking'
        );
        expect(replyProblem({ ...quiet, finishReason: 'STOP' })).toBe('no words and no tool call: it stopped (stop), 0 tokens used, 0 on thinking');
    });

    it('puts the provider error first, with its status only', () => {
        expect(replyProblem({ ...quiet, error: true, errorStatus: 400 })).toBe('the provider failed (400)');
        expect(replyProblem({ ...quiet, error: true, answered: true })).toBe('the provider failed');
    });
});

describe('providerErrorText', () => {
    it('keeps one short line', () => {
        const text = providerErrorText(new Error(`OpenAI API error: 400 {\n  "error": "${'context too long '.repeat(40)}"\n}`));
        expect(text).not.toContain('\n');
        expect(text.length).toBe(200);
        expect(text.endsWith('…')).toBe(true);
    });

    it('drops a login written into an address', () => {
        expect(providerErrorText(new TypeError('Request cannot be constructed from a URL that includes credentials: https://me:hunter2@llm.example.com/v1'))).toBe(
            'Request cannot be constructed from a URL that includes credentials: https://[redacted]@llm.example.com/v1'
        );
    });

    it('drops a key or token the provider repeated', () => {
        expect(providerErrorText(new Error('OpenAI API error: 401 Incorrect API key provided: sk-proj-abcDEF1234567890xyz.'))).toBe(
            'OpenAI API error: 401 Incorrect API key provided: [redacted].'
        );
        expect(providerErrorText('Authorization failed for Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig on retry')).toBe('Authorization failed for [redacted] on retry');
        expect(providerErrorText(`key ${'A1b2'.repeat(10)} was rejected`)).toBe('key [redacted] was rejected');
        expect(providerErrorText('AIzaSyD-1234567890abcdefghijklmnop is not valid')).toBe('[redacted] is not valid');
    });

    it('keeps the words of an ordinary error', () => {
        expect(providerErrorText(new Error("This model's maximum context length is 8192 tokens"))).toBe(
            "This model's maximum context length is 8192 tokens"
        );
    });

    it('does not hold the event loop on a very long run of letters (a refusal read up to the bound), and still drops a login and a key in the same text', () => {
        const started = Date.now();
        const text = providerErrorText(`${'x'.repeat(65_536)} https://me:hunter2@llm.example.com/v1 sk-proj-abcDEF1234567890xyz`);
        // This took about four seconds when the run was tried from every letter
        expect(Date.now() - started).toBeLessThan(1000);
        expect(text).toContain('[redacted]');
        expect(text).not.toContain('hunter2');
        // the long run of x is itself taken for a key, so the key must be shown gone on its own
        expect(text).not.toContain('sk-proj-abcDEF1234567890xyz');
        expect(providerErrorText(`${'x'.repeat(50_000)} see https://me:hunter2@llm.example.com/v1`)).not.toContain('hunter2');
        expect(providerErrorText('abc https://me:hunter2@host/x and ftp://u:p@h/y')).toBe('abc https://[redacted]@host/x and ftp://[redacted]@h/y');
    });

    it('drops a login after punctuation, and in a long run of scheme characters, without trying every character of the run', () => {
        expect(providerErrorText('failed: ...https://me:hunter2@host/x')).toBe('failed: ...https://[redacted]@host/x');
        expect(providerErrorText('(https://me:hunter2@host/x)')).toBe('(https://[redacted]@host/x)');
        expect(providerErrorText('see ,ftp://u:hunter2@h/y')).toBe('see ,ftp://[redacted]@h/y');
        // a run of scheme characters that no token pattern takes whole (a `.` breaks it), short enough that the login stays inside the 200 characters kept
        const scheme = 'a+.-'.repeat(10);
        expect(providerErrorText(` ...${scheme}://me:hunter2@host/x`)).toBe(`...${scheme}://[redacted]@host/x`);
        const started = Date.now();
        const run = 'a+.-'.repeat(20_000);
        // the same run, very long: it must not hold the loop (what is kept of it is cut at 200 characters, so only the time is judged here)
        expect(providerErrorText(` ...${run}://me:hunter2@host/x`)).not.toContain('hunter2');
        // many starts in one text stay linear
        expect(providerErrorText('x://a@'.repeat(5_000))).not.toContain('a@');
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('reads a plain string and an empty error', () => {
        expect(providerErrorText('timeout')).toBe('timeout');
        expect(providerErrorText(new Error(''))).toBe('unknown error');
    });
});

describe('refusalReason (8 Dec)', () => {
    const openai = (message: string, extra: Record<string, unknown> = {}) => `OpenAI API error: 400 ${JSON.stringify({ error: { message, type: 'invalid_request_error', ...extra } })}`;

    it('names a refused request field, with the param and code OpenAI gives', () => {
        expect(refusalReason(openai("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", { param: 'max_tokens', code: 'unsupported_parameter' }))).toBe(
            'a request field is refused; fields: max_tokens, max_completion_tokens; param max_tokens; code unsupported_parameter'
        );
    });

    it('names tools that need the Responses API', () => {
        expect(refusalReason(openai('Function tools with reasoning_effort are not supported for gpt-6.2-sol in /v1/chat/completions. Tool calling requires the Responses API.'))).toBe(
            'needs the Responses API + tools not supported; fields: tools, reasoning_effort'
        );
    });

    it('names a model that is not there, a key out of credit and a rejected key', () => {
        expect(refusalReason(openai('The model `chat-nope` does not exist or you do not have access to it.', { code: 'model_not_found' }))).toBe('model not found for this key; code model_not_found');
        expect(refusalReason('OpenAI API error: 429 {"error":{"message":"You exceeded your current quota, please check your plan and billing details.","code":"insufficient_quota"}}')).toBe(
            'out of credit; code insufficient_quota'
        );
        expect(refusalReason('OpenAI API error: 401 Incorrect API key provided: sk-proj-abc.')).toBe('key rejected');
    });

    it('copies none of the provider\'s sentence: a quote, an echoed word, a number or an address never rides in (#1841)', () => {
        const echo = refusalReason(openai("Invalid 'messages[2].content': 'my secret plan is to move to Lisbon, call +965 5551234 or mail me@example.com'. Unsupported parameter."));
        expect(echo).toBe('a request field is refused');
        expect(echo).not.toMatch(/secret|Lisbon|965|example/);
        expect(refusalReason('This request was refused: CANARY-PROVIDER-quince-5507')).toBe('blocked by the provider\'s policy');
        expect(refusalReason('Something went wrong with CANARY-PROVIDER-quince-5507')).toBe('kind not recognised');
    });

    it('takes a param only when it starts with a field we send, and a code only from a fixed list: a custom endpoint can write anything there', () => {
        for (const extra of [
            { param: 'kuwait_salary_5000', code: 'john.smith-secret' },
            { param: 'my.home.address.street', code: 'ahmad' },
            { param: 'tools.my_secret_plan', code: 'Call me on 555' },
        ]) {
            const odd = refusalReason(openai('Unsupported parameter', extra));
            expect(odd).toBe('a request field is refused');
        }
        // Cut off before the JSON ends, the same
        expect(refusalReason('OpenAI API error: 400 {"error":{"message":"Unsupported parameter","param":"kuwait_salary_5000","code":"ahmad"')).toBe('a request field is refused');
        expect(refusalReason(openai('Unsupported parameter', { param: 'tools[3].function.name' }))).toBe('a request field is refused; param tools[n].function.name');
        expect(refusalReason(openai('Bad request', { param: 'user', code: 'invalid_value' }))).toBe('kind not recognised; fields: user; param user; code invalid_value');
    });

    it('reads kinds and fields from the provider\'s message, not from words a message quotes: ordinary words that are fields are never named from a sentence', () => {
        expect(refusalReason(openai('billing policy: stop store seed thinking user metadata messages'))).toBe("out of credit + blocked by the provider's policy");
    });

    it('is at most 160 characters, and nothing when there is nothing', () => {
        expect(refusalReason(`OpenAI API error: 400 ${'too long, unsupported parameter, tools not supported, Responses API, model not found, quota, ' .repeat(5)} max_tokens temperature top_p stream_options tools reasoning_effort prompt_cache_key`)!.length).toBeLessThanOrEqual(160);
        expect(refusalReason(undefined)).toBeUndefined();
        expect(refusalReason('')).toBeUndefined();
    });
});

describe('a no-tools refusal is only an explicit lack of model support (#1568)', () => {
    const body = (message: string) => JSON.stringify({ error: { message, type: 'invalid_request_error' } });

    it.each([
        'This model does not support tools. Use the Responses API.',
        'Function calling is not supported on this route, use the responses api for tools.',
        'This model does not support tools. Call /v1/responses instead.',
    ])('"%s" is a redirect, not a lack of support', (message) => {
        const reason = refusalReason(`OpenAI API error: 400 ${body(message)}`)!;
        expect(reason).toContain('needs the Responses API');
        expect(reason).not.toContain(NO_TOOLS_REFUSAL);
    });

    it.each(['This model does not support tools.', 'registry.example/model does not support function calling'])('"%s" still asks the owner to pick another model', (message) => {
        expect(refusalReason(`OpenAI API error: 400 ${body(message)}`)!.split(';')[0]).toBe(NO_TOOLS_REFUSAL);
    });
});
