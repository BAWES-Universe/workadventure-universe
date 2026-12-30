/**
 * A call with no tools never asks for a tool and never shows a tool call or a page as words (16 Dec, Imagine [Music]): the carry-on call
 * failed, the retry with no tools was told to "pass the media in make_artifact", and typed the call and a whole page into the chat.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { openToolGate } from "./helpers/openToolGate";

vi.mock("@sentry/node", () => ({
  startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) =>
    callback({
      end: vi.fn(),
      setAttribute: vi.fn(),
      spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })),
    })
  ),
  startInactiveSpan: vi.fn(),
  getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
  getActiveSpan: vi.fn(() => null),
  setConversationId: vi.fn(),
  captureException: vi.fn(),
}));
vi.mock("@sentry/core", () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock("../ai/PostHogClient", () => ({
  captureAiGeneration: vi.fn(),
  captureAiTrace: vi.fn(),
  flushPostHog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../ai/encryption", () => ({
  decryptApiKey: vi.fn(() => "decrypted-key"),
}));
const mockGenerateStream = vi.fn();
vi.mock("../ai/AIProviderRegistry", () => ({
  AIProviderRegistry: vi.fn().mockImplementation(() => ({
    generateStream: mockGenerateStream,
    getOrCreateProvider: vi.fn(),
    supportsVision: vi.fn(() => false),
  })),
}));
vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));
const mockExecuteToolCall = vi.fn();
vi.mock("../mcp/MCPConnector", () => ({
  MCPConnector: {
    discoverToolsWithMapping: vi.fn(async () => ({
      tools: [
        {
          type: "function",
          function: {
            name: "generate_music",
            description: "Makes a song",
            parameters: {},
          },
        },
      ],
      toolServerMap: new Map([
        [
          "generate_music",
          {
            serverId: "s1",
            serverUrl: "https://music.test/mcp",
            authType: "none",
            title: "Make a song",
          },
        ],
      ]),
    })),
    executeToolCall: (...args: unknown[]) => mockExecuteToolCall(...args),
    clearCache: vi.fn(),
  },
  toolTimeoutMs: vi.fn(() => 60_000),
  signInRefusalOf: vi.fn(() => undefined),
}));

const LIMITS = {
  replyTokens: 16000,
  steps: 2,
  continuations: 1,
  messages: 8,
  readChars: 10000,
  waitSeconds: 120,
  artifactBytes: 1048576,
  artifactVersions: 0,
  artifactSaveSeconds: 60,
  guard: true,
  roomChars: 80000,
};

function buildMocks(limits: Record<string, unknown> = LIMITS) {
  const admin: any = {
    isConfigured: () => true,
    getAIProviderCredentials: vi.fn(),
    getBotAiCredentials: vi.fn().mockResolvedValue({
      providerId: "deepseek-flash",
      name: "DeepSeek V4 Flash",
      type: "openai",
      enabled: true,
      endpoint: "https://api.deepseek.com",
      apiKeyEncrypted: "iv:tag:data",
      model: "deepseek-v4-flash",
      temperature: 0.7,
      maxTokens: 16000,
      supportsStreaming: true,
      supportsVision: null,
      visionModel: null,
      defaultVision: false,
      settings: {},
      source: "universe-ai",
      limits,
    }),
    reportAiHealth: vi.fn().mockResolvedValue(undefined),
    trackAIUsage: vi.fn().mockResolvedValue(undefined),
    getRoomMetadata: vi.fn().mockResolvedValue(null),
    getAvailableAIProviders: vi.fn().mockResolvedValue([]),
    makeArtifact: vi.fn(),
  };
  const memory: any = {
    getMemory: vi.fn(() => ({
      userUuid: "test-uuid",
      dmRoomId: "!dm:matrix.test",
    })),
    appendVisionDescription: vi.fn(),
    getPendingMediaNotice: vi.fn(() => ""),
    setHistoryWindow: vi.fn(),
  };
  return { admin, memory };
}

const META = { tokensUsed: 5, latency: 10, error: false };
/** The first call: asks for the music tool. */
async function* callsMusic() {
  yield {
    content: "",
    done: false,
    toolCalls: [
      {
        id: "c1",
        name: "generate_music",
        arguments: JSON.stringify({ prompt: "a song" }),
      },
    ],
  };
  yield { content: "", done: true, metadata: META };
}
/** The carry-on call that failed: no words, no call, an error and no status (a dropped stream). */
async function* failsToCarryOn() {
  yield {
    content: "",
    done: true,
    metadata: { tokensUsed: 0, latency: 10, error: true },
  };
}
function says(text: string) {
  return async function* () {
    // In pieces, as a provider streams
    for (let i = 0; i < text.length; i += 7)
      yield { content: text.slice(i, i + 7), done: false };
    yield { content: "", done: true, metadata: META };
  };
}
async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
  const chunks: any[] = [];
  for await (const chunk of generator) chunks.push(chunk);
  return chunks;
}

const TYPED_CALL = 'make_artifact: {"title":"Pet care grid","media":["m1"]}';
const WRITTEN_MUSIC = 'generate_music: {"prompt":"a song about pets"}';
const PAGE =
  "<!DOCTYPE html><html><head><style>body{background:#fff}</style></head><body><h1>CARE GRID</h1><p>Vet clinic, pet store, grooming</p></body></html>";

describe("AIService – a call with no tools never shows a tool call or a page as words (16 Dec)", () => {
  let AIService: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("BOT_ARTIFACTS_ENABLED", "true");
    vi.stubEnv("UPLOADER_URL", "http://uploader.test");
    vi.stubEnv("BOT_SERVICE_TOKEN", "token");
    mockGenerateStream.mockReset();
    mockExecuteToolCall.mockReset();
    // What the connector hands back for a call that ran: the content list itself
    mockExecuteToolCall.mockResolvedValue([
      {
        type: "text",
        text: JSON.stringify({ audio_url: "https://music.test/song.mp3" }),
      },
    ]);
    AIService = (await import("../ai/AIService")).AIService;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const reply = (
    service: any,
    message = "make me a song and a page about it"
  ) =>
    drain(
      service.generateBotResponseStream(
        "bot-1",
        42,
        message,
        "You are a bot.",
        "universe-ai",
        "!dm:matrix.test",
        "",
        undefined,
        undefined,
        undefined,
        undefined,
        "dm"
      )
    );
  const said = (chunks: any[]) => chunks.map((chunk) => chunk.content).join("");

  it("shows only the honest line when the tools-off answer is the typed call and a page (the 16 Dec shape)", async () => {
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(mockGenerateStream).toHaveBeenCalledTimes(3);
    expect(said(chunks)).toBe("No new version was saved.");
    expect(said(chunks)).not.toContain("make_artifact");
    expect(said(chunks)).not.toContain("DOCTYPE");
    expect(admin.makeArtifact).not.toHaveBeenCalled();
    // The step ends in the person's words, never the model's
    const started = chunks.find((chunk) =>
      chunk.toolSteps?.some((step: any) => step.id.startsWith("held-"))
    );
    const ended = chunks.find((chunk) =>
      chunk.toolStepResults?.some(
        (r: any) => r.done === "Couldn't finish the artifact"
      )
    );
    expect(started.toolSteps[0].doing).toBe("Making an artifact");
    expect(started.toolSteps[0].id).toBe(ended.toolStepResults[0].id);
    expect(ended.toolStepResults[0].ok).toBe(false);
    expect(chunks[chunks.length - 1].done).toBe(true);
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  it("holds the same answer when 'Say when nothing was saved' is off for the bot: the page is never shown", async () => {
    const { admin, memory } = buildMocks({ ...LIMITS, guard: false });
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).toBe("No new version was saved.");
  });

  it("holds a whole page with no tool call written, and a call written alone", async () => {
    for (const answer of [
      PAGE,
      TYPED_CALL,
      '{"name":"make_artifact","arguments":{"title":"x"}}',
    ]) {
      mockGenerateStream.mockReset();
      const { admin, memory } = buildMocks();
      mockGenerateStream
        .mockImplementationOnce(callsMusic)
        .mockImplementationOnce(failsToCarryOn)
        .mockImplementationOnce(says(answer));
      const chunks = await reply(
        openToolGate(new AIService(memory, admin, "http://admin.local"))
      );
      expect(said(chunks)).toBe("No new version was saved.");
    }
  });

  it("lets a normal tools-off answer through unchanged", async () => {
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(
        says("Your song is ready: it is an upbeat 8-bit funk tune.")
      );
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).toBe(
      "Your song is ready: it is an upbeat 8-bit funk tune."
    );
    expect(
      chunks.some((chunk) =>
        chunk.toolStepResults?.some(
          (r: any) => r.done === "Couldn't finish the artifact"
        )
      )
    ).toBe(false);
    expect(chunks[chunks.length - 1].done).toBe(true);
  });

  it("asks the tools-off call for no tool: no tool name, no media notice, and says plainly that tools are off", async () => {
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(says("Done."));
    await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    // The call with tools carried the media notice; the tools-off retry did not
    const withTools = String(mockGenerateStream.mock.calls[1][7]?.after);
    expect(withTools).toContain("Media you can put in an artifact this turn");
    const retry = String(mockGenerateStream.mock.calls[2][2]);
    expect(mockGenerateStream.mock.calls[2][4]).toEqual([]);
    expect(retry).not.toContain("Media you can put in an artifact");
    // The steps stay as they were (they hold what the tool gave back); the closing line after them names no tool
    const closing = retry.slice(retry.indexOf("Continue this reply"));
    expect(closing).toContain("Tools are off for this answer");
    expect(closing).not.toMatch(
      /make_artifact|change_artifact|make_file|generate_music|Media you can put/
    );
    expect(retry).toContain("=== Step 1 ===");
    expect(retry).toContain("https://music.test/song.mp3");
  });

  it("holds a typed artifact call at the step limit too, and says the fixed line", async () => {
    const { admin, memory } = buildMocks({ ...LIMITS, steps: 1 });
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).not.toContain("DOCTYPE");
    expect(said(chunks)).not.toContain("make_artifact");
    expect(said(chunks)).toContain("No new version was saved.");
    const synthesis = String(mockGenerateStream.mock.calls[2][2]);
    expect(synthesis).toContain("Tools are off for this answer");
    expect(mockGenerateStream.mock.calls[2][4]).toEqual([]);
  });

  it("says the plain sentence of the step limit when a written call to another App's tool is held (no artifact was the aim)", async () => {
    vi.stubEnv("BOT_ARTIFACTS_ENABLED", "false");
    const { admin, memory } = buildMocks({ ...LIMITS, steps: 1 });
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(says(WRITTEN_MUSIC));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).toBe(
      "I've gathered information. One moment while I put it together."
    );
    expect(
      chunks.some((chunk) =>
        chunk.toolSteps?.some((step: any) => step.id.startsWith("held-"))
      )
    ).toBe(false);
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  it("says the plain fallback, not the artifact line, when a written call to another App's tool is held while artifacts are on", async () => {
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(says(WRITTEN_MUSIC));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).toBe("Let me check on that for you.");
    expect(said(chunks)).not.toContain("No new version was saved.");
    expect(
      chunks.some((chunk) =>
        chunk.toolSteps?.some((step: any) => step.id.startsWith("held-"))
      )
    ).toBe(false);
  });

  it("says the fixed line for a whole page held while the Brick could make artifacts, though no call was written", async () => {
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(says(PAGE));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).toBe("No new version was saved.");
  });

  it("never carries on a held answer, even when the provider said it was cut off", async () => {
    const { admin, memory } = buildMocks();
    const cutOffPage = async function* () {
      yield { content: `${TYPED_CALL}\n\n${PAGE}`, done: false };
      yield {
        content: "",
        done: true,
        metadata: { ...META, truncated: true, finishReason: "length" },
      };
    };
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(cutOffPage);
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    // No fourth call to carry on the page
    expect(mockGenerateStream).toHaveBeenCalledTimes(3);
    expect(said(chunks)).toBe("No new version was saved.");
  });

  it("never carries on a held answer of the first call's retry either", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield { content: "Working on it.", done: false };
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    const cutOffPage = async function* () {
      yield { content: `${TYPED_CALL}\n\n${PAGE}`, done: false };
      yield {
        content: "",
        done: true,
        metadata: { ...META, truncated: true, finishReason: "length" },
      };
    };
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(cutOffPage);
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(mockGenerateStream).toHaveBeenCalledTimes(2);
    expect(said(chunks)).toBe("Working on it.\n\nNo new version was saved.");
  });

  it("says the fixed line once when the words before the first call's retry already claimed a save (the saved-artifact check answers)", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "I've built the dashboard, open the card.",
        done: false,
      };
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`))
      .mockImplementationOnce(says("I couldn't make it."));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    const text = said(chunks);
    expect(text.split("No new version was saved.")).toHaveLength(2);
    expect(text).not.toContain("DOCTYPE");
    expect(text).toContain("I couldn't make it.");
  });

  it("holds the first call's tools-off retry too (a call with no name), and its closing names no tool", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(mockGenerateStream).toHaveBeenCalledTimes(2);
    expect(mockGenerateStream.mock.calls[1][4]).toEqual([]);
    expect(String(mockGenerateStream.mock.calls[1][2])).toContain(
      "Tools are off for this answer"
    );
    expect(said(chunks)).toBe("No new version was saved.");
    expect(chunks[chunks.length - 1].done).toBe(true);
  });

  it("lets that retry's normal answer through", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(says("Hello! How can I help?"));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local")),
      "hi"
    );
    expect(said(chunks)).toBe("Hello! How can I help?");
  });

  it("says the plain sentence, never an empty reply, when the first call's retry is held with nothing said before and no artifact in sight", async () => {
    vi.stubEnv("BOT_ARTIFACTS_ENABLED", "false");
    vi.stubEnv("UPLOADER_URL", "");
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(says(WRITTEN_MUSIC));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local")),
      "hi"
    );
    expect(said(chunks)).toBe("Let me check on that for you.");
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  it('says "No file was sent." for a whole page held in a turn that could make files and no artifacts', async () => {
    vi.stubEnv("BOT_ARTIFACTS_ENABLED", "false");
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(says(PAGE));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(said(chunks)).toBe("No file was sent.");
    expect(said(chunks)).not.toContain("No new version was saved.");
  });

  it('never says "No new version was saved." when an artifact was saved earlier in the turn: the plain sentence stands', async () => {
    const { admin, memory } = buildMocks({ ...LIMITS, steps: 1 });
    admin.makeArtifact = vi.fn(async () => ({
      artifact: {
        id: "art-1",
        title: "Board",
        kind: "app",
        makerName: "Scout",
      },
      version: { number: 1, summary: null },
      hidden: false,
    }));
    async function* savesAndMusic() {
      yield {
        content: "",
        done: false,
        toolCalls: [
          {
            id: "a1",
            name: "make_artifact",
            arguments: JSON.stringify({
              title: "Board",
              kind: "app",
              content: "<h1>first version</h1>",
            }),
          },
          {
            id: "c1",
            name: "generate_music",
            arguments: JSON.stringify({ prompt: "a song" }),
          },
        ],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(savesAndMusic)
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
    expect(said(chunks)).not.toContain("No new version was saved.");
    expect(said(chunks)).not.toContain("DOCTYPE");
    expect(said(chunks)).toContain(
      "I've gathered information. One moment while I put it together."
    );
    expect(
      chunks.some((chunk) =>
        chunk.toolStepResults?.some((result: any) =>
          String(result.id).startsWith("held-")
        )
      )
    ).toBe(false);
  });

  it("drops a continuation of a clean retry that writes a page, and keeps what the retry said", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    const cutOffClean = async function* () {
      yield { content: "Here is the plan, step one is", done: false };
      yield {
        content: "",
        done: true,
        metadata: { ...META, truncated: true, finishReason: "length" },
      };
    };
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(cutOffClean)
      .mockImplementationOnce(says(` to start.\n\n${TYPED_CALL}\n\n${PAGE}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local")),
      "hi"
    );
    expect(mockGenerateStream).toHaveBeenCalledTimes(3);
    expect(said(chunks)).toBe("Here is the plan, step one is");
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  it("lets a clean continuation of that retry through, in one piece", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    const cutOffClean = async function* () {
      yield { content: "Here is the plan, step one is", done: false };
      yield {
        content: "",
        done: true,
        metadata: { ...META, truncated: true, finishReason: "length" },
      };
    };
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(cutOffClean)
      .mockImplementationOnce(says(" to start."));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local")),
      "hi"
    );
    expect(said(chunks)).toBe("Here is the plan, step one is to start.");
  });

  it("drops a continuation of the carry-on call's clean retry that writes a page too", async () => {
    const { admin, memory } = buildMocks();
    const cutOffClean = async function* () {
      yield { content: "Your song is ready, it is", done: false };
      yield {
        content: "",
        done: true,
        metadata: { ...META, truncated: true, finishReason: "length" },
      };
    };
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(failsToCarryOn)
      .mockImplementationOnce(cutOffClean)
      .mockImplementationOnce(
        says(` an upbeat tune.\n\n${TYPED_CALL}\n\n${PAGE}`)
      );
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(mockGenerateStream).toHaveBeenCalledTimes(4);
    expect(said(chunks)).toBe("Your song is ready, it is");
    expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
  });

  const cutOffSaying = (text: string) =>
    async function* () {
      yield { content: text, done: false };
      yield {
        content: "",
        done: true,
        metadata: { ...META, truncated: true, finishReason: "length" },
      };
    };

  it("drops a typed call written by the continuation of a cut-off first reply, and lets a clean one through", async () => {
    for (const [more, shown] of [
      [
        ` to start.\n\n${TYPED_CALL}\n\n${PAGE}`,
        "Here is the plan, step one is",
      ],
      [" to start.", "Here is the plan, step one is to start."],
    ]) {
      mockGenerateStream.mockReset();
      const { admin, memory } = buildMocks();
      mockGenerateStream
        .mockImplementationOnce(cutOffSaying("Here is the plan, step one is"))
        .mockImplementationOnce(says(more));
      const chunks = await reply(
        openToolGate(new AIService(memory, admin, "http://admin.local")),
        "plan"
      );
      expect(mockGenerateStream).toHaveBeenCalledTimes(2);
      expect(said(chunks)).toBe(shown);
      expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
    }
  });

  it("carries on a page the person was already being given by a call with tools", async () => {
    const { admin, memory } = buildMocks();
    const start = "```html\n<!DOCTYPE html>\n<html>\n<head></head>\n";
    const rest = "<body>\n<h1>x</h1>\n</body>\n</html>\n```";
    mockGenerateStream
      .mockImplementationOnce(cutOffSaying(start))
      .mockImplementationOnce(says(rest));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local")),
      "show me a page"
    );
    expect(said(chunks)).toBe(start + rest);
  });

  it("drops a typed call written by the continuation of a cut-off reply after a tool ran", async () => {
    const { admin, memory } = buildMocks();
    mockGenerateStream
      .mockImplementationOnce(callsMusic)
      .mockImplementationOnce(cutOffSaying("Your song is ready, it is"))
      .mockImplementationOnce(says(` upbeat.\n\n${TYPED_CALL}`));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    expect(mockGenerateStream).toHaveBeenCalledTimes(3);
    expect(said(chunks)).toBe("Your song is ready, it is");
  });

  it('says "No file was sent." for a written make_file call even when the words before it claim a save (the saved-artifact check adds its own line)', async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "I've built the dashboard, open the card.",
        done: false,
      };
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(
        says('make_file: {"name":"Notes","format":"md","content":"x"}')
      )
      .mockImplementationOnce(says("I couldn't make it."));
    const chunks = await reply(
      openToolGate(new AIService(memory, admin, "http://admin.local"))
    );
    const text = said(chunks);
    expect(text).toContain("No file was sent.");
    expect(text.split("No file was sent.")).toHaveLength(2);
    expect(text).not.toContain("make_file");
  });

  it("holds a call tag and a page that start in the middle of a line, with nothing of them said", async () => {
    for (const answer of [
      'Sure! <tool_call>{"name":"make_artifact","arguments":{"title":"x"}}</tool_call>',
      "Here is your page: <!DOCTYPE html><html><head><title>x</title></head><body>hi</body></html>",
    ]) {
      mockGenerateStream.mockReset();
      const { admin, memory } = buildMocks();
      mockGenerateStream
        .mockImplementationOnce(callsMusic)
        .mockImplementationOnce(failsToCarryOn)
        .mockImplementationOnce(says(answer));
      const chunks = await reply(
        openToolGate(new AIService(memory, admin, "http://admin.local"))
      );
      expect(said(chunks)).toBe("No new version was saved.");
    }
  });

  it("says the fixed line itself on a regeneration (isRetry), where the saved-artifact check does not run", async () => {
    const { admin, memory } = buildMocks();
    async function* noName() {
      yield {
        content: "I've built the dashboard, open the card.",
        done: false,
      };
      yield {
        content: "",
        done: false,
        toolCalls: [{ id: "c0", name: "", arguments: "{}" }],
      };
      yield { content: "", done: true, metadata: META };
    }
    mockGenerateStream
      .mockImplementationOnce(noName)
      .mockImplementationOnce(says(`${TYPED_CALL}\n\n${PAGE}`));
    const service = openToolGate(
      new AIService(memory, admin, "http://admin.local")
    );
    const chunks = await drain(
      service.generateBotResponseStream(
        "bot-1",
        42,
        "make a page",
        "You are a bot.",
        "universe-ai",
        "!dm:matrix.test",
        "",
        undefined,
        undefined,
        undefined,
        undefined,
        "dm",
        undefined,
        undefined,
        undefined,
        true
      )
    );
    const text = said(chunks);
    expect(mockGenerateStream).toHaveBeenCalledTimes(2);
    expect(text).toBe(
      "I've built the dashboard, open the card.\n\nNo new version was saved."
    );
  });
});
