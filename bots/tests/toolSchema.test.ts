/**
 * Claude and OpenAI refuse the whole request (400) for a tool schema with oneOf, anyOf or allOf at its top, so one such
 * tool silenced every reply of a Brick on a person's own key. These pin what leaves the bot server.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@sentry/node", () => ({
    startSpan: vi.fn((_opts: unknown, callback: (span: any) => any) => callback({ setStatus: vi.fn(), setAttribute: vi.fn() })),
}));
vi.mock("../ai/encryption", () => ({ decryptApiKey: vi.fn(() => "sk-person") }));
vi.mock("../ai/ownComputerFetch", () => ({ ownComputerFetch: vi.fn() }));

import { AnthropicProvider } from "../ai/providers/AnthropicProvider";
import { OpenAIProvider } from "../ai/providers/OpenAIProvider";
import { flattenToolSchema } from "../ai/providers/toolSchema";
import type { AIProviderConfig } from "../ai/types";

const pages = { type: "array", minItems: 1, maxItems: 20, items: { type: "string" } };
/** The shape Orbit sends for reading web pages (lib/instant/tools.ts, cutSchema), one of the Instant Apps a Brick has by default. */
const readPages = {
    type: "object",
    properties: { urls: pages, ids: pages, text: { type: "boolean" } },
    required: [],
    allOf: [
        { anyOf: [{ required: ["urls"] }, { required: ["ids"] }] },
        { anyOf: [{ properties: { urls: { maxItems: 0 }, ids: { maxItems: 1 } } }, { properties: { urls: { maxItems: 1 }, ids: { maxItems: 0 } } }] },
    ],
};

const tool = (name: string, parameters: unknown) => ({ type: "function", function: { name, description: `Does ${name}.`, parameters } });

const config = (extra: Partial<AIProviderConfig> = {}): AIProviderConfig => ({
    providerId: "key",
    name: "My key",
    type: "anthropic",
    enabled: true,
    endpoint: "https://api.anthropic.com/v1",
    apiKeyEncrypted: "iv:tag:data",
    model: "claude-opus-5-6",
    temperature: 0.7,
    maxTokens: 300,
    supportsStreaming: true,
    settings: {},
    ...extra,
});

function answer(): Response {
    const events = [
        { type: "message_start", message: { id: "m", usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
    ];
    const text = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
    const body = new ReadableStream({
        start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
        },
    });
    return { ok: true, status: 200, body, text: async () => "" } as unknown as Response;
}

function refusal(message: string): Response {
    const text = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } });
    return { ok: false, status: 400, text: async () => text } as unknown as Response;
}

async function drain(generator: AsyncGenerator<any>) {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

describe("flattenToolSchema", () => {
    it("leaves a schema without a top-level combinator exactly as it was", () => {
        const schema = { type: "object", properties: { a: { anyOf: [{ type: "string" }, { type: "null" }] } } };
        expect(flattenToolSchema(schema).schema).toBe(schema);
    });

    it("keeps the arguments, says the one-of rule in words and does not change the original", () => {
        const before = JSON.stringify(readPages);
        const { schema, notes } = flattenToolSchema(readPages);
        expect(schema).toEqual({ type: "object", properties: readPages.properties, required: [] });
        expect(notes).toEqual(["Give at least one of: urls; ids."]);
        expect(JSON.stringify(readPages)).toBe(before);
    });

    it("says a choice inside an alternative as part of that alternative only", () => {
        const { notes } = flattenToolSchema({
            type: "object",
            anyOf: [{ required: ["urls"] }, { oneOf: [{ required: ["x"] }, { required: ["y"] }] }],
        });
        expect(notes).toEqual(["Give at least one of: urls; (exactly one of: x; y)."]);
    });

    it("keeps what allOf requires and the arguments only a branch names, through a $ref too", () => {
        const { schema } = flattenToolSchema({
            type: "object",
            $defs: { ById: { type: "object", properties: { kind: { const: "id" }, id: { type: "string" } }, required: ["id"] } },
            allOf: [{ properties: { q: { type: "string" } }, required: ["q"] }],
            oneOf: [{ $ref: "#/$defs/ById" }, { properties: { kind: { const: "name" } }, required: ["kind"] }],
        });
        expect(schema.required).toEqual(["q"]);
        expect(schema.properties).toEqual({ q: { type: "string" }, kind: { anyOf: [{ const: "id" }, { const: "name" }] }, id: { type: "string" } });
        expect(schema.allOf).toBeUndefined();
        expect(schema.oneOf).toBeUndefined();
    });
});

describe("tools sent to the model", () => {
    const originalFetch = global.fetch;
    let fetchMock: ReturnType<typeof vi.fn>;
    const sent = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);
    beforeEach(() => {
        fetchMock = vi.fn().mockImplementation(async () => answer());
        global.fetch = fetchMock as unknown as typeof fetch;
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        global.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it("Claude gets no top-level combinator", async () => {
        await drain(new AnthropicProvider().generateStream("s", "hi", config(), [tool("read_pages", readPages)]));
        const [sentTool] = sent().tools;
        expect(sentTool.input_schema.allOf).toBeUndefined();
        expect(sentTool.input_schema.properties.urls).toEqual(pages);
        expect(sentTool.description).toBe("Does read_pages. Give at least one of: urls; ids.");
    });

    it("an OpenAI key gets none either", async () => {
        const provider = new OpenAIProvider();
        await drain(provider.generateStream("s", "hi", config({ type: "openai", endpoint: "https://api.openai.com/v1", model: "gpt-4o-mini" }), [tool("read_pages", readPages)])).catch(() => undefined);
        expect(sent().tools[0].function.parameters.allOf).toBeUndefined();
        expect(sent().tools[0].function.description).toBe("Does read_pages. Give at least one of: urls; ids.");
    });

    it("a tool Claude still refuses is left out and the reply goes on", async () => {
        fetchMock.mockImplementationOnce(async () => refusal("tools.1.custom.input_schema: JSON schema is invalid"));
        const chunks = await drain(new AnthropicProvider().generateStream("s", "hi", config(), [tool("good", {}), tool("bad", {})]));
        expect(sent(1).tools.map((one: any) => one.name)).toEqual(["good"]);
        expect(chunks.map((chunk) => chunk.content).join("")).toBe("Hi");
    });

    it("leaves the tools out altogether when the only one is refused, and keeps the cache marker on the last one left", async () => {
        fetchMock.mockImplementationOnce(async () => refusal("tools.0.custom.name: String should match pattern"));
        await drain(new AnthropicProvider().generateStream("s", "hi", config(), [tool("bad", {})]));
        expect(sent(1).tools).toBeUndefined();
        expect(sent(1).tool_choice).toBeUndefined();

        fetchMock.mockClear();
        fetchMock.mockImplementationOnce(async () => refusal("tools.1.custom.input_schema: invalid"));
        const big = { type: "object", properties: { a: { type: "string", description: "x".repeat(4000) } } };
        await drain(new AnthropicProvider().generateStream("s", "hi", config(), [tool("good", big), tool("bad", {})]));
        expect(sent(0).tools[1].cache_control).toEqual({ type: "ephemeral" });
        expect(sent(1).tools[0].cache_control).toEqual({ type: "ephemeral" });
    });

    it("gives up after three refused tools", async () => {
        fetchMock.mockImplementation(async () => refusal("tools.0.custom.input_schema: invalid"));
        const chunks = await drain(new AnthropicProvider().generateStream("s", "hi", config(), [1, 2, 3, 4, 5].map((n) => tool(`t${n}`, {}))));
        expect(chunks[chunks.length - 1].metadata).toMatchObject({ error: true, errorStatus: 400 });
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });
});
