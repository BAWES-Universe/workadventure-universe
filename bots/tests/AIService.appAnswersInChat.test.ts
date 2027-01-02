/**
 * An App's answer in chat is read as a goal reads it (#2677): clutter out first, whole items only after that, within the Brick's own
 * "Room for tool results in one reply", and what still does not reach the model is counted as numbers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';
import { appResultsInChat, reportRoomLoss, shareRoom } from '../ai/appAnswersInChat';
import { StepRoom } from '../ai/replySteps';
import { allowed, SERVER_EVENTS } from '../ai/telemetryAllowlist';
import { cleanedLength, fitAppAnswer, fitAppAnswerCounted } from '../server/BrickAppAnswer';
import { captureServerEvent } from '../ai/PostHogClient';

const broken = vi.hoisted(() => ({ cleaning: false }));

vi.mock('@sentry/node', () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) =>
        callback({ end: vi.fn(), setAttribute: vi.fn(), setStatus: vi.fn(), spanContext: vi.fn(() => ({ spanId: 's', traceId: 't' })) })
    ),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
    captureException: vi.fn(),
    captureMessage: vi.fn(),
    addBreadcrumb: vi.fn(),
}));
vi.mock('@sentry/core', () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock('../ai/PostHogClient', () => ({
    captureAiGeneration: vi.fn(),
    captureAiTrace: vi.fn(),
    captureServerEvent: vi.fn(),
    flushPostHog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../ai/encryption', () => ({ decryptApiKey: vi.fn(() => 'decrypted-key') }));
const mockGenerateStream = vi.fn();
vi.mock('../ai/AIProviderRegistry', () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({
        generateStream: mockGenerateStream,
        getOrCreateProvider: vi.fn(),
        supportsVision: vi.fn(() => false),
    })),
}));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
vi.mock('../mcp/MCPConnector', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../mcp/MCPConnector')>()),
    MCPConnector: { discoverToolsWithMapping: vi.fn(), executeToolCall: vi.fn(), clearCache: vi.fn(), noteRefused: vi.fn() },
}));
vi.mock('../server/BrickAppAnswer', async (importOriginal) => {
    const real = await importOriginal<typeof import('../server/BrickAppAnswer')>();
    return {
        ...real,
        cleanedLength: (...args: Parameters<typeof real.cleanedLength>) => {
            if (broken.cleaning) throw new Error('cannot clean');
            return real.cleanedLength(...args);
        },
        fitAppAnswerCounted: (...args: Parameters<typeof real.fitAppAnswerCounted>) => {
            if (broken.cleaning) throw new Error('cannot clean');
            return real.fitAppAnswerCounted(...args);
        },
    };
});

const ROOM = 80_000;
const ENTRY = { serverId: 's1', serverUrl: 'https://apps.example.com', authType: 'none', serverName: 'Gmail' };
/** A mail App's tools are named as one; every other made-up tool is some other App's. */
const entryOf = (name: string) => (name.startsWith('GMAIL') ? ENTRY : { ...ENTRY, serverId: 's2', serverName: 'Tables' });

const prose = (length: number) => 'An ordinary line about the visa appointment. '.repeat(Math.ceil(length / 45)).slice(0, length);

/** A made-up HTML mail, as a mail App gives one: its HTML, an encoded copy and its routing headers. */
function mail(n: number, htmlChars: number) {
    // As a newsletter is: nearly all of it is markup and styles
    const block = `<table style="border-collapse:collapse;width:100%;font-family:Arial,sans-serif"><tr><td style="padding:12px 24px;${'margin:0;'.repeat(40)}">News.</td></tr></table>`;
    const html = `<html><body>${block.repeat(Math.ceil(htmlChars / block.length))}</body></html>`;
    return {
        messageId: `msg-${n}`,
        threadId: `thr-${n}`,
        sender: `sender${n}@example.com`,
        subject: `Subject ${n}.`,
        date: `2026-11-${String(n + 1).padStart(2, '0')}T09:00:00Z`,
        html,
        payload: {
            mimeType: 'multipart/alternative',
            headers: [
                { name: 'Subject', value: `Subject ${n}.` },
                { name: 'Received', value: 'from mail.example.com by mx.example.com' },
            ],
            parts: [{ mimeType: 'text/html', body: { data: Buffer.from(html).toString('base64url') } }],
        },
    };
}

const blocks = (...answers: unknown[]) => answers.map((answer) => ({ type: 'text', text: JSON.stringify(answer) }));
const rows = (count: number, each = 1_000) => ({ rows: Array.from({ length: count }, (_, id) => ({ id, note: prose(each) })) });

function buildService({ roomChars = ROOM, privateBot = false } = {}) {
    const admin: any = {
        isConfigured: () => true,
        adminApiToken: 'token',
        getAIProviderCredentials: vi.fn(),
        getBotAiCredentials: vi.fn().mockResolvedValue({
            providerId: 'deepseek-flash', name: 'DeepSeek', type: 'openai', enabled: true, endpoint: 'https://api.example.com',
            apiKeyEncrypted: 'iv:tag:data', model: 'deepseek-v4-flash', temperature: 0.7, maxTokens: 16000, supportsStreaming: true,
            settings: {}, source: 'universe-ai',
            limits: { replyTokens: 16000, steps: 5, continuations: 1, messages: 8, readChars: 10000, waitSeconds: 120, artifactBytes: 1048576, artifactVersions: 0, artifactSaveSeconds: 60, guard: true, roomChars },
        }),
        reportAiHealth: vi.fn().mockResolvedValue(undefined),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isBotPrivate: vi.fn().mockResolvedValue(privateBot),
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: 'test-uuid', dmRoomId: '!dm:matrix.test' })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ''),
        setHistoryWindow: vi.fn(),
    };
    const service = new AIService(memory, admin, 'http://admin.local');
    // Orbit's say on each call is not what is tested here: every call runs
    service['toolGate'] = { decide: () => Promise.resolve({ kind: 'run' }), offers: () => Promise.resolve(true), appPolicy: () => Promise.resolve(null) } as never;
    return service;
}

/** The App tools the Brick has, and what each call of them answers, in order. */
function apps(answers: Array<[name: string, answer: unknown]>) {
    const names = [...new Set(answers.map(([name]) => name))];
    vi.mocked(MCPConnector.discoverToolsWithMapping).mockResolvedValue({
        tools: names.map((name) => ({ type: 'function', function: { name, description: 'made up', parameters: { type: 'object', properties: {} } } })),
        toolServerMap: new Map(names.map((name) => [name, entryOf(name)])),
        issues: undefined,
    } as never);
    for (const [, answer] of answers) vi.mocked(MCPConnector.executeToolCall).mockResolvedValueOnce(answer as never);
}

/** The model asks for these tools, then answers; `seen` holds the steps the answering call was given. */
async function reply(service: AIService, names: string[], { channel = 'dm' as 'dm' | 'world', then = undefined as (() => AsyncGenerator<any>) | undefined, signal = undefined as AbortSignal | undefined } = {}) {
    let seen: any;
    mockGenerateStream.mockImplementationOnce(async function* () {
        yield { content: '', done: false, toolCalls: names.map((name, i) => ({ id: `call_${i}`, name, arguments: '{}' })) };
        yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
    });
    mockGenerateStream.mockImplementationOnce((...args: any[]) => {
        seen = structuredClone(args[7]);
        if (then) return then();
        return (async function* () {
            yield { content: 'Done.', done: false };
            yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        })();
    });
    for await (const _chunk of service.generateBotResponseStream('bot-1', 42, 'list them', 'You are a bot.', 'universe-ai', '!dm:matrix.test', '', undefined, undefined, signal, undefined, channel)) {
        // read to the end
    }
    return (seen.steps[0].results as { content: string }[]).map((result) => result.content);
}

const events = () => vi.mocked(captureServerEvent).mock.calls;
/** The JSON after the tool's name. */
const read = (content: string) => JSON.parse(content.slice(content.indexOf(': ') + 2));

beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateStream.mockReset();
    vi.mocked(MCPConnector.executeToolCall).mockReset();
    broken.cleaning = false;
});

describe('an App answer in chat', () => {
    it.each([2_000, 10_000, 30_000])('gives the model all 20 mails of about %i characters of HTML', async (htmlChars) => {
        apps([['GMAIL_FETCH_EMAILS', blocks({ messages: Array.from({ length: 20 }, (_, n) => mail(n, htmlChars)) })]]);
        const [content] = await reply(buildService(), ['GMAIL_FETCH_EMAILS']);
        const { messages } = read(content!) as { messages: Array<{ messageId: string; subject: string; date: string }> };
        expect(messages.map(({ messageId, subject, date }) => [messageId, subject, date])).toEqual(
            Array.from({ length: 20 }, (_, n) => [`msg-${n}`, `Subject ${n}.`, `2026-11-${String(n + 1).padStart(2, '0')}T09:00:00Z`])
        );
        expect(content).not.toContain('Only the first');
        expect(content).not.toContain('Showing');
        expect(content).not.toContain('Received');
        // Only clutter went: counted as cleaned, nothing lost
        expect(events()[0]![2]).toMatchObject({ app_answers_cleaned: 1, app_answers_shortened: 0, characters_lost: 0 });
    });

    it('leaves whole items out of a long list, says so, and counts it without a word of it', async () => {
        apps([['list_rows', blocks(rows(200))]]);
        const [content] = await reply(buildService(), ['list_rows']);
        expect(content).toMatch(/Showing \d+ of 200/);
        expect(content).not.toContain('Only the first');
        expect(content.length).toBeLessThanOrEqual(ROOM * 0.9);
        read(content);
        expect(events()).toHaveLength(1);
        const [distinctId, event, properties] = events()[0]!;
        expect([distinctId, event]).toEqual(['bot-server', 'tool_results_shortened']);
        expect(properties).toEqual({ results_cut: 0, results_set_aside: 0, app_answers_shortened: 1, app_answers_content_left_out: 0, app_answers_cleaned: 0, characters_lost: expect.any(Number), place: 'direct', room_chars: ROOM });
        expect(properties.characters_lost as number).toBeGreaterThan(100_000);
        expect(allowed(event, SERVER_EVENTS[event]!, properties)).toEqual(properties);
    });

    it('sends the same numbers, and no id, for a private Brick, and says "room" on the map', async () => {
        for (const channel of ['dm', 'world'] as const) {
            apps([['list_rows', blocks(rows(200))]]);
            await reply(buildService({ privateBot: true }), ['list_rows'], { channel });
        }
        expect(events().map(([, , properties]) => properties.place)).toEqual(['direct', 'room']);
        for (const [distinctId, , { place, ...numbers }] of events()) {
            expect(distinctId).toBe('bot-server');
            expect([...Object.keys(numbers), 'place'].sort()).toEqual(Object.keys(SERVER_EVENTS.tool_results_shortened!).sort());
            // Nothing but numbers beside the place: no id, name or word
            expect(Object.values(numbers).every((value) => typeof value === 'number')).toBe(true);
            expect(['direct', 'room']).toContain(place);
        }
    });

    it('shares the room between two large answers of one round, so neither is cut again', async () => {
        apps([['list_a', blocks(rows(200))], ['list_b', blocks(rows(100))]]);
        const contents = await reply(buildService(), ['list_a', 'list_b']);
        for (const content of contents) {
            expect(content).not.toContain('Only the first');
            expect(read(content)).toBeDefined();
            expect(content).toMatch(/Showing \d+ of [12]00/);
        }
        expect(contents.join('').length).toBeLessThanOrEqual(ROOM * 0.9);
        expect(contents.join('').length).toBeGreaterThan(ROOM * 0.8);
        expect(events()[0]![2]).toMatchObject({ results_cut: 0, app_answers_shortened: 2 });
    });

    it('gives what a short answer leaves to a longer one, whichever came first', async () => {
        apps([['list_a', blocks(rows(200))], ['list_b', blocks(rows(2))]]);
        const [long, short] = await reply(buildService(), ['list_a', 'list_b']);
        expect(short).toBe(`list_b: ${JSON.stringify(rows(2))}`);
        expect(long!.length).toBeGreaterThan(ROOM * 0.8);
        expect(long).not.toContain('Only the first');
        expect(events()[0]![2]).toMatchObject({ app_answers_shortened: 1 });
    });

    it('shares the room between several text blocks of one answer', async () => {
        apps([['list_rows', blocks(rows(100), rows(100), rows(3))]]);
        const [content] = await reply(buildService(), ['list_rows']);
        expect(content).not.toContain('Only the first');
        expect(content!.length).toBeLessThanOrEqual(ROOM * 0.9);
        expect(content!.match(/Showing \d+ of 100/g)).toHaveLength(2);
        expect(content!.endsWith(JSON.stringify(rows(3)))).toBe(true);
        // One answer, however many of its blocks were shortened
        expect(events()[0]![2]).toMatchObject({ app_answers_shortened: 1 });
    });

    it('keeps links, resource addresses and addresses of uploaded files beside a shortened answer', async () => {
        apps([
            ['list_rows', [
                { type: 'text', text: JSON.stringify(rows(200)) },
                { type: 'text', text: 'https://cdn.example.com/chart.bin' },
                { type: 'resource', resource: { uri: 'file:///notes.md', text: '# Notes' } },
                { type: 'resource_link', uri: 'https://example.com/report', name: 'Report' },
                { type: 'image', mimeType: 'image/png' },
            ]],
        ]);
        const [content] = await reply(buildService(), ['list_rows']);
        expect(content!.startsWith('list_rows: {')).toBe(true);
        expect(content).toMatch(/Showing \d+ of 200/);
        expect(content!.endsWith('\nhttps://cdn.example.com/chart.bin\nfile:///notes.md\n# Notes\nReport (https://example.com/report)\n[image: image/png]')).toBe(true);
        expect(content).not.toContain('Only the first');
    });

    it('is sized to a small room', async () => {
        apps([['list_rows', blocks(rows(100, 100))], ['list_more', blocks(rows(100, 100))]]);
        const contents = await reply(buildService({ roomChars: 4_000 }), ['list_rows', 'list_more']);
        for (const content of contents) {
            expect(content).toMatch(/Showing \d+ of 100/);
            expect(content).not.toContain('Only the first');
            read(content);
        }
        expect(contents.join('').length).toBeLessThanOrEqual(3_600);
        expect(events()[0]![2]).toMatchObject({ room_chars: 4_000 });
    });

    it('is byte for byte as before when it fits and has nothing to take out', async () => {
        const answers: unknown[] = [
            [{ type: 'text', text: '{\n  "id": 12345678901234567890,\n  "ok": true\n}' }],
            [{ type: 'text', text: 'Found 3 issues' }, { type: 'resource_link', uri: 'https://example.com/a' }],
            [{ id: 1 }, { id: 2 }],
            [],
            { found: 2, page: `<html><body>${'<p>hi</p>'.repeat(40)}</body></html>` },
        ];
        const service = buildService();
        apps(answers.map((answer, i) => [`tool_${i}`, answer]));
        const contents = await reply(service, answers.map((_, i) => `tool_${i}`));
        expect(contents).toEqual(answers.map((result, i) => service['formatToolResult']({ id: 'x', name: `tool_${i}`, result }, 'bot-1', true)));
        expect(events()).toHaveLength(0);
    });

    it('is not shortened for being over nine tenths of the room when it fits the whole of it', async () => {
        const text = prose(ROOM * 0.95);
        apps([['read_doc', [{ type: 'text', text }]]]);
        const [content] = await reply(buildService(), ['read_doc']);
        expect(content).toBe(`read_doc: ${text}`);
        expect(events()).toHaveLength(0);
    });

    it('keeps every item when cleaned it is over nine tenths of the room and fits the whole of it', async () => {
        const answer = { messages: Array.from({ length: 20 }, (_, n) => ({ ...mail(n, 10_000), text: prose(3_350) })) };
        const cleaned = cleanedLength(blocks(answer)[0]!.text, true);
        expect(cleaned).toBeGreaterThan(ROOM * 0.92);
        expect(cleaned).toBeLessThan(ROOM * 0.98);
        expect(blocks(answer)[0]!.text.length).toBeGreaterThan(ROOM);
        apps([['GMAIL_FETCH_EMAILS', blocks(answer)]]);
        const [content] = await reply(buildService(), ['GMAIL_FETCH_EMAILS']);
        expect(read(content!).messages).toHaveLength(20);
        expect(content).not.toContain('Only the first');
        expect(content).not.toContain('Showing');
        expect(events()[0]![2]).toMatchObject({ app_answers_cleaned: 1, app_answers_shortened: 0, characters_lost: 0 });
    });

    it('is written as before when cleaning it fails', async () => {
        broken.cleaning = true;
        const answer = blocks({ messages: [mail(1, 40_000)] });
        apps([['GMAIL_FETCH_EMAILS', answer]]);
        const [content] = await reply(buildService(), ['GMAIL_FETCH_EMAILS']);
        // As written today, so the room cuts it as it did
        expect(content!.startsWith(`GMAIL_FETCH_EMAILS: ${answer[0]!.text.slice(0, 50_000)}`)).toBe(true);
        expect(content).toContain('Only the first');
    });

    it('is counted when the reply then fails or is stopped', async () => {
        apps([['list_rows', blocks(rows(200))]]);
        // eslint-disable-next-line require-yield
        const fails = async function* () {
            throw new Error('provider down');
        };
        await reply(buildService(), ['list_rows'], { then: fails });
        expect(events()).toHaveLength(1);

        const stop = new AbortController();
        apps([['list_rows', blocks(rows(200))]]);
        const stopped = async function* () {
            stop.abort();
            yield { content: 'Do', done: false };
        };
        await reply(buildService(), ['list_rows'], { then: stopped, signal: stop.signal });
        expect(events()).toHaveLength(2);
    });
});

/** An HTML-only newsletter, mostly markup, with these links in it. */
const newsletter = (links: string[], markup: number) =>
    `<html><body>${links.map((href, i) => `<p style="${'margin:0;'.repeat(20)}"><a class="x" href="${href}">Story ${i}</a></p>`).join('')}${'<div style="padding:0;margin:0;font-family:Arial,sans-serif"></div>'.repeat(Math.ceil(markup / 68))}</body></html>`;
const encoded = (text: string) => Buffer.from(text).toString('base64url');
/** A message as a mail service's own API gives it: every body encoded, a snippet beside them. */
const apiMail = (n: number, parts: Array<[mimeType: string, text: string]>) => ({
    id: `m${n}`,
    threadId: `t${n}`,
    snippet: `Snippet ${n}`,
    payload: { mimeType: 'multipart/alternative', body: { size: 0 }, parts: parts.map(([mimeType, text]) => ({ mimeType, filename: '', body: { data: encoded(text) } })) },
});

describe('links and words in what is read from HTML or from an encoded body', () => {
    it('keeps the links of a newsletter, however they are written', async () => {
        const html = newsletter(['https://example.com/a?x=1&amp;y=2', 'https://example.com/b'], 100_000).replace(
            '</body>',
            `<a href='https://example.com/c'>Third</a> <a href=https://example.com/d>Fourth</a> <a href="mailto:news@example.com">news@example.com</a> <a href="https://example.com/e"><img src="x.png"></a> <a href="/relative">Local</a></body>`
        );
        apps([['GMAIL_FETCH_EMAILS', blocks({ subject: 'Weekly', html })]]);
        const [content] = await reply(buildService(), ['GMAIL_FETCH_EMAILS']);
        const text = read(content!).html as string;
        for (const link of ['Story 0 (https://example.com/a?x=1&y=2)', 'Story 1 (https://example.com/b)', 'Third (https://example.com/c)', 'Fourth (https://example.com/d)', 'mailto:news@example.com', 'https://example.com/e']) {
            expect(text).toContain(link);
        }
        expect(text).not.toContain('(mailto:');
        expect(text).not.toContain('relative');
        expect(text).toMatch(/\[Read from HTML: [\d,]+ characters of markup left out\.\]$/);
        expect(events()[0]![2]).toMatchObject({ app_answers_cleaned: 1, app_answers_shortened: 0, characters_lost: 0 });
    });

    it.each([
        [`data-note=" href='https://wrong.example.com'" href="https://right.example.com"`, 'https://right.example.com'],
        [`href="https://right.example.com" data-note=" href='https://wrong.example.com'"`, 'https://right.example.com'],
        [`data-note=' href="https://wrong.example.com"' href='https://right.example.com'`, 'https://right.example.com'],
        [`href='https://right.example.com' data-note=' href="https://wrong.example.com"'`, 'https://right.example.com'],
        [`title="x"href="https://right.example.com"`, 'https://right.example.com'],
        [`HREF = https://right.example.com`, 'https://right.example.com'],
        [`data-href="https://wrong.example.com" xlink:href="https://wrong.example.com" href = 'https://right.example.com'`, 'https://right.example.com'],
        [`data-href="https://wrong.example.com" xlink:href="https://wrong.example.com"`, null],
        [`title=" href=https://wrong.example.com "`, null],
        [`href="/here" href="https://wrong.example.com"`, null],
        [`class="button" download`, null],
    ])('takes a link\'s own first href: <a %s>', (attributes, address) => {
        const html = `<html><body><a ${attributes}>Open</a>${'<div></div>'.repeat(100)}</body></html>`;
        const { text } = fitAppAnswerCounted(html, 300, false, { chat: true });
        expect(text.split('\n')[0]).toBe(address ? `Open (${address})` : 'Open');
    });

    it('leaves the link addresses out, and says so, only when they do not fit', async () => {
        const links = Array.from({ length: 10 }, (_, i) => `https://example.com/t/${'q'.repeat(500)}${i}`);
        apps([['GMAIL_FETCH_EMAILS', blocks({ subject: 'Weekly', html: newsletter(links, 2_000).replace('</body>', '<p>Run start() now.</p></body>') })]]);
        const [content] = await reply(buildService({ roomChars: 2_000 }), ['GMAIL_FETCH_EMAILS']);
        const text = read(content!).html as string;
        for (let i = 0; i < 10; i++) expect(text).toContain(`Story ${i}`);
        expect(text).not.toContain('https://');
        expect(text).toContain('Run start() now.');
        expect(text).toMatch(/Story 9\n/);
        expect(text).toContain('Its links were left out to make room.');
        expect(events()[0]![2]).toMatchObject({ app_answers_content_left_out: 1, app_answers_cleaned: 0, app_answers_shortened: 0, characters_lost: 0 });
    });

    it('shows all 20 newsletters full of long tracking links', async () => {
        const links = Array.from({ length: 30 }, (_, i) => `https://example.com/t/${'q'.repeat(400)}${i}`);
        apps([['GMAIL_FETCH_EMAILS', blocks({ messages: Array.from({ length: 20 }, (_, n) => ({ subject: `Subject ${n}.`, html: newsletter(links, 2_000) })) })]]);
        const [content] = await reply(buildService(), ['GMAIL_FETCH_EMAILS']);
        for (let n = 0; n < 20; n++) expect(content).toContain(`Subject ${n}.`);
        expect(content).not.toContain('Showing');
        expect(content).not.toContain('Only the first');
        expect(events()[0]![2]).toMatchObject({ app_answers_shortened: 0 });
    });

    it('writes links quickly on a large page of unclosed tags and quotes', () => {
        const started = Date.now();
        fitAppAnswerCounted({ html: `<html><body>${'<a href="x <a '.repeat(20_000)}<p>end</p>` }, 1_000, true, { chat: true });
        expect(Date.now() - started).toBeLessThan(3_000);
    });

    it('reads the only copy of a mail\'s words, plain before HTML, and leaves an attachment out', async () => {
        const messages = Array.from({ length: 3 }, (_, n) => apiMail(n, [['text/html', newsletter([], 3_000)], ['text/plain', `Words of mail ${n}. ${prose(30_000)}`]]));
        const htmlOnly = apiMail(3, [['text/html', newsletter(['https://example.com/only'], 3_000)]]);
        const attached = apiMail(4, [['text/plain', `Attached file. ${prose(3_000)}`]]);
        attached.payload.parts[0]!.filename = 'notes.txt';
        apps([['GMAIL_FETCH_EMAILS', blocks({ messages: [...messages, htmlOnly, attached] })]]);
        const [content] = await reply(buildService({ roomChars: 110_000 }), ['GMAIL_FETCH_EMAILS']);
        for (let n = 0; n < 3; n++) expect(content).toContain(`Words of mail ${n}.`);
        expect(content).toContain('Story 0 (https://example.com/only)');
        expect(content).not.toContain('Attached file');
        // The HTML copy of a message that has a plain one stays out
        expect(content!.match(/encoded content left out/g)).toHaveLength(4);
        // The attachment is something that may be missed
        expect(events()[0]![2]).toMatchObject({ app_answers_content_left_out: 1, app_answers_cleaned: 0 });
    });

    it('gives one copy when a message already has its words in another field', async () => {
        const words = `Words once. ${prose(40_000)}`;
        const messages = [
            { ...apiMail(1, [['text/plain', words]]), messageText: words },
            { ...apiMail(2, [['text/html', `<html><body><p>Other words. ${prose(40_000)}</p></body></html>`]]), html: `<html><body><p>Other words. ${prose(40_000)}</p></body></html>` },
        ];
        apps([['GMAIL_FETCH_EMAILS', blocks({ messages })]]);
        const [content] = await reply(buildService({ roomChars: 100_000 }), ['GMAIL_FETCH_EMAILS']);
        expect(content!.match(/Words once\./g)).toHaveLength(1);
        expect(content!.match(/Other words\./g)).toHaveLength(1);
        expect(content!.match(/encoded content left out/g)).toHaveLength(2);
        expect(events()[0]![2]).toMatchObject({ app_answers_content_left_out: 0, app_answers_cleaned: 1 });
    });

    it('leaves a non-mail App\'s encoded document as it came when the answer fits', async () => {
        const answer = blocks({ name: 'doc.bin', data: encoded(prose(5_000)), html: newsletter(['https://example.com/a'], 2_000) });
        apps([['get_doc', answer]]);
        const [content] = await reply(buildService(), ['get_doc']);
        expect(content).toBe(`get_doc: ${answer[0]!.text}`);
        expect(events()).toHaveLength(0);
    });

    it('says the markup of a too long page source was left out', async () => {
        apps([['get_source', [{ type: 'text', text: newsletter(['https://example.com/a'], 100_000) }]]]);
        const [content] = await reply(buildService(), ['get_source']);
        expect(content).toContain('Story 0 (https://example.com/a)');
        expect(content).toMatch(/\[Read from HTML: 9\d,\d{3} characters of markup left out\.\]$/);
    });

    it('does not change what a goal reads', () => {
        const answer = { messages: [apiMail(1, [['text/plain', prose(3_000)]])], html: newsletter(['https://example.com/a'], 100_000) };
        const text = fitAppAnswer(answer, 10_000, true);
        expect(text).toContain('encoded content left out');
        expect(text).not.toContain('https://example.com/a');
        expect(text).not.toContain('Read from HTML');
    });

    it('counts each answer once, as shortened, as content left out or as only cleaned', async () => {
        apps([
            ['list_rows', blocks(rows(200))],
            ['get_doc', blocks({ name: 'doc.bin', data: encoded(prose(3_000)) })],
            ['GMAIL_FETCH_EMAILS', blocks({ messages: [mail(1, 30_000)] })],
        ]);
        await reply(buildService(), ['list_rows', 'get_doc', 'GMAIL_FETCH_EMAILS']);
        expect(events()[0]![2]).toMatchObject({ app_answers_shortened: 1, app_answers_content_left_out: 1, app_answers_cleaned: 1 });
    });
});

/** A long list of mails beside an action's receipt, a link to a resource and a small answer holding an encoded document. */
const mixed = (list: unknown): Array<[string, unknown]> => [
    ['GMAIL_FETCH_EMAILS', blocks(list)],
    ['send_invite', blocks({ id: 'inv-900', status: 'sent', link: 'https://example.com/invites/900' })],
    ['find_report', [{ type: 'resource_link', uri: 'https://example.com/report.pdf', name: 'Report' }]],
    ['get_doc', blocks({ name: 'doc.bin', data: encoded(prose(3_000)) })],
];

describe('a round of several kinds of result', () => {
    const asToday = (service: AIService, [name, result]: [string, unknown]) => service['formatToolResult']({ id: 'x', name, result }, 'bot-1', true);

    it('cleans only what the room needs: the small answers stay as they came beside a long list', async () => {
        const answers = mixed({ messages: Array.from({ length: 20 }, (_, n) => mail(n, 10_000)) });
        const service = buildService();
        apps(answers);
        const [list, ...small] = await reply(service, answers.map(([name]) => name));
        for (let n = 0; n < 20; n++) expect(list).toContain(`Subject ${n}.`);
        expect(list).not.toContain('Showing');
        expect(small).toEqual(answers.slice(1).map((answer) => asToday(service, answer)));
        expect(events()[0]![2]).toMatchObject({ app_answers_shortened: 0, app_answers_content_left_out: 0, app_answers_cleaned: 1 });
    });

    it('says what was left out when even cleaned it does not fit', async () => {
        const answers = mixed({ messages: Array.from({ length: 100 }, (_, n) => ({ ...mail(n, 2_000), text: prose(2_000) })) });
        const service = buildService();
        apps(answers);
        const [list, receipt, link, doc] = await reply(service, answers.map(([name]) => name));
        expect(list).toMatch(/Showing \d+ of 100: the other \d+ were left out/);
        expect([receipt, link]).toEqual(answers.slice(1, 3).map((answer) => asToday(service, answer)));
        expect(doc).toMatch(/\[encoded content left out, [\d,]+ characters\]/);
        expect(events()[0]![2]).toMatchObject({ app_answers_shortened: 1, app_answers_content_left_out: 1, app_answers_cleaned: 0 });
    });

    it('sets an older receipt aside with a line that never asks for the action again', async () => {
        const answers: Array<[string, unknown]> = [
            ['send_invite', blocks({ id: 'inv-900', status: 'sent', link: 'https://example.com/invites/900', note: prose(300) })],
            ['list_rows', blocks(rows(2, 200))],
        ];
        apps(answers);
        const seen: any[] = [];
        for (const name of ['send_invite', 'list_rows', undefined]) {
            mockGenerateStream.mockImplementationOnce(async function* (...args: any[]) {
                seen.push(structuredClone(args[7]));
                if (name) yield { content: '', done: false, toolCalls: [{ id: name, name, arguments: '{}' }] };
                else yield { content: 'Done.', done: false };
                yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            });
        }
        for await (const _chunk of buildService({ roomChars: 700 }).generateBotResponseStream('bot-1', 42, 'invite them', 'You are a bot.', 'universe-ai', '!dm:matrix.test', '', undefined, undefined, undefined, undefined, 'dm')) {
            // read to the end
        }
        expect(seen[2].steps[0].results[0].content).toMatch(/^\[send_invite: \d+ characters, set aside to make room\. Call it again only to read it again: an action it took is already done\.\]$/);
    });
});

describe('what is not from a tool server', () => {
    const service = new AIService(null!, null!, '');
    const format = (r: any, part: any) => service['formatToolResult'](r, 'bot-1', false, part);
    const round = (room: number) => ({ format, app: () => undefined, note: () => undefined, room, said: { content: '', calls: [] }, loss: { shortened: 0, leftOut: 0, cleaned: 0, chars: 0 } });

    it('is left as it was, however long: a built-in tool and an Instant App', () => {
        const results = [
            { id: '1', name: 'get_bot_position', result: { x: 1, y: 2 } },
            { id: '2', name: 'instant_app_weather', result: { rows: rows(200), html: mail(1, 5_000).html } },
        ];
        const loss = { shortened: 0, leftOut: 0, cleaned: 0, chars: 0 };
        expect(appResultsInChat(results, { ...round(1_000), loss })).toEqual(results.map((r) => service['formatToolResult'](r, 'bot-1', false)));
        expect(loss).toEqual({ shortened: 0, leftOut: 0, cleaned: 0, chars: 0 });
    });

    it('still takes its share of the room beside an App answer', () => {
        const results = [
            { id: '1', name: 'notes', result: { text: prose(100_000) } },
            { id: '2', name: 'list_rows', result: blocks(rows(200)) },
        ];
        const [other, app] = appResultsInChat(results, { ...round(ROOM), app: (name: string) => (name === 'list_rows' ? ENTRY : undefined) });
        expect(other!.length).toBeGreaterThan(100_000);
        expect(app!.length).toBeLessThanOrEqual(ROOM * 0.45);
        expect(app!.length).toBeGreaterThan(ROOM * 0.35);
    });
});

describe('counting what the room takes out', () => {
    const step = (...sizes: number[]) => ({
        content: '',
        calls: sizes.map((_, i) => ({ id: `c${i}`, name: 'read', arguments: '{}' })),
        results: sizes.map((size, i) => ({ id: `c${i}`, name: 'read', content: 'x'.repeat(size) })),
    });

    it('counts a result cut again once, and one set aside once', () => {
        const room = new StepRoom(2_000);
        room.add(step(3_000));
        expect(room.lost).toMatchObject({ cut: 1, setAside: 0 });
        const first = room.lost.chars;
        expect(room.makeRoom()).toBe(true);
        expect(room.lost).toMatchObject({ cut: 1, setAside: 0 });
        expect(room.lost.chars).toBeGreaterThan(first);
        room.add(step(1_500));
        expect(room.lost).toMatchObject({ cut: 1, setAside: 1 });
        // All of the first result, and none of the second
        expect(room.lost.chars).toBe(3_000);
    });

    it('counts the results of a step a run leaves out whole', () => {
        const room = new StepRoom(100, true);
        room.add(step(20));
        room.add({ ...step(30), content: 'y'.repeat(90) });
        expect(room.lost.setAside).toBe(1);
        expect(room.lost.chars).toBeGreaterThanOrEqual(20);
    });

    it('sends nothing when nothing was lost, and never throws', () => {
        reportRoomLoss('goal', ROOM, { cut: 0, setAside: 0, chars: 0 });
        expect(events()).toHaveLength(0);
        vi.mocked(captureServerEvent).mockImplementationOnce(() => {
            throw new Error('down');
        });
        expect(() => reportRoomLoss('goal', ROOM, { cut: 1, setAside: 0, chars: 5 })).not.toThrow();
    });

    it('counts a goal run as "goal"', async () => {
        const service = buildService({ roomChars: 2_000 });
        mockGenerateStream.mockImplementationOnce(async function* () {
            yield { content: '', done: false, toolCalls: [{ id: 'a', name: 'read', arguments: '{}' }] };
            yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        });
        mockGenerateStream.mockImplementationOnce(async function* () {
            yield { content: '', done: false, toolCalls: [{ id: 'b', name: 'finish', arguments: '{}' }] };
            yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        });
        const ran = await service.runBrickTask({
            botId: 'bot-1', providerId: 'universe-ai', system: 's', user: 'u', tools: [], maxSteps: 3, final: 'finish',
            permit: () => Promise.resolve(true), runTool: () => Promise.resolve('x'.repeat(5_000)), usage: { runId: 'run-1', attempt: 1 },
        });
        expect(ran.ended).toBe('final');
        expect(events()).toHaveLength(1);
        expect(events()[0]![2]).toMatchObject({ place: 'goal', results_cut: 1, app_answers_shortened: 0, room_chars: 2_000 });
    });

    it('shares by what is wanted, shortest first', () => {
        const given: number[] = [];
        const take = (want: number) => ({ want, take: (max: number) => (given.push(max), Math.min(want, max)) });
        shareRoom([take(900), take(100), take(900)], 1_000);
        expect(given).toEqual([100, 450, 450]);
    });
});
