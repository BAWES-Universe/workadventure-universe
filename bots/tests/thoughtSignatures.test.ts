/**
 * Gemini 3 and later refuse the next call of a tool loop unless the call they made comes back with its thought signature.
 * The loop keeps only a call's id, name and arguments, so OpenAIProvider remembers the signature and puts it back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@sentry/node", () => ({
    startSpan: vi.fn((_opts: unknown, callback: (span: any) => any) => callback({ setStatus: vi.fn(), setAttribute: vi.fn() })),
}));
vi.mock("../ai/encryption", () => ({ decryptApiKey: vi.fn(() => "sk-person") }));

import { OpenAIProvider } from "../ai/providers/OpenAIProvider";
import { NO_SIGNATURE } from "../ai/providers/thoughtSignatures";
import type { AIProviderConfig } from "../ai/types";

const config = (endpoint = "https://generativelanguage.googleapis.com/v1beta/openai"): AIProviderConfig => ({
    providerId: "key-gemini",
    name: "Gemini",
    type: "openai",
    enabled: true,
    endpoint,
    apiKeyEncrypted: "iv:tag:data",
    model: "gemini-flash-latest",
    temperature: 0.7,
    maxTokens: 300,
    supportsStreaming: true,
    settings: {},
});

const call = (id: string, name: string, signature?: string) => ({
    index: 0,
    id,
    type: "function",
    function: { name, arguments: "{}" },
    ...(signature ? { extra_content: { google: { thought_signature: signature } } } : {}),
});

const stream = (...deltas: unknown[]) =>
    new Response(deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join("") + "data: [DONE]\n\n", { status: 200 });

const steps = (...ids: string[]) => ({ steps: [{ content: "", calls: ids.map((id) => ({ id, name: "look", arguments: "{}" })), results: ids.map((id) => ({ id, name: "look", content: "seen" })) }] });

describe("Gemini thought signatures", () => {
    const originalFetch = global.fetch;
    let fetchMock: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        fetchMock = vi.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
    });
    afterEach(() => {
        global.fetch = originalFetch;
    });

    const run = async (cfg: AIProviderConfig, delta: unknown, given?: ReturnType<typeof steps>) => {
        fetchMock.mockResolvedValueOnce(stream(delta));
        for await (const _ of new OpenAIProvider().generateStream("s", "hi", cfg, undefined, undefined, undefined, given)) void _;
        return JSON.parse(fetchMock.mock.calls.at(-1)![1].body).messages;
    };
    const sentCalls = (messages: any[]) => messages.find((m) => m.role === "assistant").tool_calls;

    it("sends a call's signature back with it on the next step", async () => {
        await run(config(), { tool_calls: [call("call-a", "look", "sig-A")] });
        const messages = await run(config(), { content: "done" }, steps("call-a"));
        expect(sentCalls(messages)[0].extra_content).toEqual({ google: { thought_signature: "sig-A" } });
    });

    it("sends Google's own stand-in for the first call of a step it has no signature for, and nothing for the rest", async () => {
        const messages = await run(config(), { content: "done" }, steps("other-1", "other-2"));
        expect(sentCalls(messages)[0].extra_content).toEqual({ google: { thought_signature: NO_SIGNATURE } });
        expect(sentCalls(messages)[1]).not.toHaveProperty("extra_content");
    });

    it("does not send one of two signatures that came under the same id", async () => {
        await run(config(), { tool_calls: [call("call-twice", "look", "sig-1")] });
        await run(config(), { tool_calls: [call("call-twice", "look", "sig-2")] });
        const messages = await run(config(), { content: "done" }, steps("call-twice"));
        expect(sentCalls(messages)[0].extra_content.google.thought_signature).toBe(NO_SIGNATURE);
    });

    it("keeps parallel conversations on different providers separate when the call ids match", async () => {
        const first = config();
        const second = { ...config(), providerId: "other-gemini" };
        await run(first, { tool_calls: [call("reused", "look", "first")] });
        await run(second, { tool_calls: [call("reused", "look", "second")] });
        const a = await run(first, { content: "done" }, steps("reused"));
        const b = await run(second, { content: "done" }, steps("reused"));
        expect(sentCalls(a)[0].extra_content.google.thought_signature).toBe("first");
        expect(sentCalls(b)[0].extra_content.google.thought_signature).toBe("second");
    });

    it("leaves every other company's request as it was", async () => {
        const messages = await run(config("https://api.deepseek.com/v1"), { content: "done" }, steps("call-x"));
        expect(sentCalls(messages)[0]).toEqual({ id: "call-x", type: "function", function: { name: "look", arguments: "{}" } });
    });
});
