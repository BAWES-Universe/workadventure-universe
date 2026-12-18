/**
 * Run in the packaged image with networking disabled, after file-reading-load.ts prepare.
 * The provider, admin service and App discovery are local fixtures. No model, account, or token is needed.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { MCPConnector } from '../mcp/MCPConnector';
import { AIService } from '../ai/AIService';
import { ConversationMemory } from '../memory/ConversationMemory';
import { FileParser } from '../services/FileParser';
import { ParserPool, PoolRefusal, processExecutor, DOWNLOAD_CAP_BYTES } from '../services/filereading/ParserPool';
import type { ReadJob } from '../services/filereading/types';

const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const pool = ParserPool.shared();
const job: ReadJob = { kind: 'spreadsheet', mimeType, maxChars: FileParser.MAX_FILE_CHARS, timeLimitMs: pool.config.timeoutMs };
const probe = join(__dirname, 'parser-limits.cjs');

async function proveLimit() {
    const version = execFileSync('/usr/bin/prlimit', ['--version'], { encoding: 'utf8' }).trim();
    const report = await processExecutor({ script: probe })(job, Buffer.alloc(0), {});
    console.log(version, report.summary);
    // The preloader asks for a buffer larger than the actual kernel limit, before any RSS poll can occur.
    const pressure = processExecutor({ nodeArgs: ['--require', probe] });
    const ticket = pool.admit({ owner: 'proof', priority: 'background' });
    const normal = pool.config.executor;
    pool.config.executor = pressure;
    try {
        await assert.rejects(ticket.run(job, Buffer.alloc(0)), (error: unknown) => error instanceof PoolRefusal && error.outcome === 'safety_limit');
    } finally {
        ticket.release();
        pool.config.executor = normal;
    }
    assert.equal(pool.stats().outcomes.safety_limit, 1);
    console.log('over_limit=safety_limit parent=alive');
}

async function startup() {
    // Empty input exercises boot through the first response, without charging workbook parsing.
    const measure = async (exec: ReturnType<typeof processExecutor>) => {
        const start = performance.now();
        const result = await exec(job, Buffer.alloc(0), {});
        assert.equal(result.outcome, 'invalid');
        return Math.round(performance.now() - start);
    };
    const before = await measure(processExecutor({ script: join(__dirname, '../services/filereading/parserChild.cjs') }));
    const after = await measure(processExecutor());
    console.log('startup_ms', { before, after });
}

function ordinaryChat() {
    MCPConnector.discoverToolsWithMapping = async () => ({ tools: [], toolServerMap: new Map() });
    const admin = {
        getAIProviderCredentials: async () => ({
            providerId: 'local',
            name: 'Fixture',
            type: 'lmstudio',
            enabled: true,
            model: 'fixture',
            endpoint: 'https://provider.invalid',
            supportsStreaming: true,
            settings: {},
        }),
        getRoomMetadata: async () => null,
        getAvailableAIProviders: async () => [],
        checkReplyAllowance: async () => ({ allowed: true }),
        trackAIUsage: async () => undefined,
        isBotPrivate: async () => false,
    };
    const memory = new ConversationMemory();
    const service = new AIService(memory, admin as never, 'https://admin.invalid');
    service['providerRegistry'].registerProvider('local', {
        isReady: () => true,
        getName: () => 'local',
        supportsStreaming: () => true,
        supportsVision: () => false,
        generate: async () => {
            throw new Error('stream only');
        },
        async *generateStream() {
            yield { content: 'Hello.', done: false };
            yield { content: '', done: true };
        },
    });
    return async () => {
        const start = performance.now();
        let answer = '';
        let finished = false;
        for await (const chunk of service.generateBotResponseStream('fixture', 1, 'Hi', 'You are Guide.', 'local', 'space', '')) {
            answer += chunk.content;
            finished ||= chunk.done;
        }
        assert.ok(finished && answer.trim() === 'Hello.', 'reply did not complete');
        return performance.now() - start;
    };
}

async function underLoad() {
    const reply = ordinaryChat();
    const idle = await reply();
    const bytes = new Uint8Array(readFileSync(join(tmpdir(), 'file-reading-load', 'bigSheet.xlsx')));
    assert.ok(bytes.byteLength <= DOWNLOAD_CAP_BYTES && bytes.byteLength > 0);
    const url = 'https://files.example/workbook';
    const times: number[] = [];
    const start = performance.now();
    const initial = pool.stats().peakChildRssBytes;
    const read = FileParser.withLoadedFiles(new Map([[url, { bytes: bytes.buffer, type: mimeType }]]), () =>
        FileParser.parseFile(url, mimeType, FileParser.MAX_FILE_CHARS, { priority: 'background', owner: 'keeper' })
    );
    // Wait for an actual RSS sample from this child. A queued job or a read on the calling thread cannot pass.
    let done = false;
    const checked = read.finally(() => {
        done = true;
    });
    while (!done) {
        await wait(20); // file-reading-load.ts probe interval
        if (done || !pool.stats().running || pool.stats().peakChildRssBytes <= initial) continue;
        const ms = await reply();
        if (pool.stats().running && !done) times.push(ms);
    }
    const result = await checked;
    assert.ok(!result.outcome && result.metadata?.sheetCount && result.text, 'large read failed');
    assert.ok(times.length, 'no complete reply overlapped a running background worker');
    assert.equal(pool.stats().ticketsOut, 0);
    assert.equal(pool.stats().heldBytes, 0);
    times.sort((a, b) => a - b);
    const quantile = (p: number) => +times[Math.floor((times.length - 1) * p)].toFixed(2);
    console.log('background=read', {
        bytes: bytes.byteLength,
        elapsedMs: Math.round(performance.now() - start),
        peakChildRssBytes: pool.stats().peakChildRssBytes,
    });
    console.log('reply_ms', { n: times.length, idle: +idle.toFixed(2), p50: quantile(0.5), p95: quantile(0.95), max: quantile(1) });
}

async function main() {
    await proveLimit();
    await startup();
    await underLoad();
    console.log('parser_proof=PASS');
}
main().catch((error) => {
    console.error('parser_proof=FAIL', error instanceof PoolRefusal ? error.outcome : error);
    process.exitCode = 1;
});
