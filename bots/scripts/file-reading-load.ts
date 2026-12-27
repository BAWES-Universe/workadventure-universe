/**
 * A load harness for file reading on a bot server: the same script, run against the code before and after the parser pool, so the
 * two can be compared like for like, from bots/: first `npx tsx scripts/file-reading-load.ts prepare` (makes the files, once), then
 * `npx tsx scripts/file-reading-load.ts [scenario…]`. With no name or several, each scenario runs in a process of its own, so one's
 * memory peaks never show in another's numbers.
 *
 * It plays a bot server in one process: ordinary traffic (a heartbeat timer and a local HTTP "chat" that answers every 20 ms, whose
 * lateness is what every conversation on a real server would feel) runs all the while files are read through `FileParser.parseFile`
 * the way a reply and the file keeper read them. Files come from made-up documents (generated once into the temp folder), handed
 * over as already-loaded bytes so nothing touches the network.
 *
 * Prints one JSON line per scenario: wall time, how long the thread was held up (p50/p95/p99/max, ms), the chat probe's response
 * time, the largest this process and (when there is one) the parser process were, and how each read ended.
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import * as XLSX from 'xlsx';
import { FileParser } from '../services/FileParser';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DIR = join(tmpdir(), 'file-reading-load');
mkdirSync(DIR, { recursive: true });

function noise(n: number, seed: number): string {
    // Text that does not compress much, like real data
    let x = seed;
    let out = '';
    for (let i = 0; i < n; i++) {
        x = (x * 1664525 + 1013904223) >>> 0;
        out += (x >>> 8).toString(36);
    }
    return out.slice(0, n);
}

function bigWorkbook(targetMb: number): Uint8Array {
    const path = join(DIR, `big-${targetMb}.xlsx`);
    if (existsSync(path)) return new Uint8Array(readFileSync(path));
    const wb = XLSX.utils.book_new();
    let size = 0;
    let tab = 0;
    while (size < targetMb * 1024 * 1024) {
        const rows: string[][] = [];
        for (let r = 0; r < 12000; r++) rows.push(Array.from({ length: 10 }, (_, c) => noise(18, tab * 1e6 + r * 13 + c)));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), `Tab${++tab}`);
        const probe = XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer;
        size = probe.byteLength;
        if (size >= targetMb * 1024 * 1024) writeFileSync(path, new Uint8Array(probe));
    }
    return new Uint8Array(readFileSync(path));
}

function smallWorkbook(i: number): Uint8Array {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: 40 }, (_, r) => [`row ${r}`, r * i, 'x'.repeat(20)])), 'Data');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

import { deflateRawSync } from 'node:zlib';
function crc32(data: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function zipOf(entries: Array<{ name: string; data: Buffer }>): Uint8Array {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const compressed = deflateRawSync(entry.data);
        const name = Buffer.from(entry.name);
        const crc = crc32(entry.data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(entry.data.length, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, compressed);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(entry.data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);
        offset += local.length + name.length + compressed.length;
    }
    const dir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, dir, end]));
}

function bigDocx(words: number): Uint8Array {
    const body = Array.from({ length: Math.ceil(words / 12) }, (_, i) => `<w:p><w:r><w:t xml:space="preserve">${noise(70, i)} ${noise(40, i + 7)}</w:t></w:r></w:p>`).join('');
    return zipOf([
        { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
        { name: '_rels/.rels', data: Buffer.from('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
        { name: 'word/document.xml', data: Buffer.from(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`) },
    ]);
}

interface File {
    name: string;
    mime: string;
    bytes: Uint8Array;
}

/** Makes the files once, in a process of its own, so building them leaves nothing in the memory the runs are measured in. */
function prepare(): void {
    writeFileSync(join(DIR, 'bigSheet.xlsx'), bigWorkbook(24));
    writeFileSync(join(DIR, 'bigDoc.docx'), bigDocx(400_000));
    const book = Buffer.from(bigWorkbook(1));
    writeFileSync(join(DIR, 'zipOfSheets.zip'), zipOf(Array.from({ length: 8 }, (_, i) => ({ name: `book-${i + 1}.xlsx`, data: book }))));
    for (let i = 0; i < 12; i++) writeFileSync(join(DIR, `small${i}.xlsx`), smallWorkbook(i + 1));
}

function files(): Record<string, File> {
    const read = (file: string) => new Uint8Array(readFileSync(join(DIR, file)));
    return {
        bigSheet: { name: 'bigSheet', mime: XLSX_MIME, bytes: read('bigSheet.xlsx') },
        bigDoc: { name: 'bigDoc', mime: DOCX, bytes: read('bigDoc.docx') },
        zipOfSheets: { name: 'zipOfSheets', mime: 'application/zip', bytes: read('zipOfSheets.zip') },
        ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`small${i}`, { name: `small${i}`, mime: XLSX_MIME, bytes: read(`small${i}.xlsx`) }])),
    };
}

const SCENARIOS: Record<string, (f: Record<string, File>) => Array<{ file: File; background?: boolean }>> = {
    // Nothing but ordinary traffic: the baseline of the harness itself
    idle: () => [],
    // The reported file: one large workbook, read once
    oneBigSheet: (f) => [{ file: f.bigSheet }],
    // The keeper reads two at a time, so two large workbooks at once
    twoBigSheets: (f) => [{ file: f.bigSheet }, { file: f.bigSheet, background: true }],
    // A large Word file
    oneBigDoc: (f) => [{ file: f.bigDoc }],
    // A ZIP of workbooks (before the change it is "content not extracted")
    zipOfSheets: (f) => [{ file: f.zipOfSheets }],
    // A storm: several big files from several people at once, with many small ones among them
    storm: (f) => [
        { file: f.bigSheet },
        { file: f.bigSheet, background: true },
        { file: f.bigDoc },
        { file: f.zipOfSheets },
        ...Array.from({ length: 12 }, (_, i) => ({ file: f[`small${i}`], background: i % 2 === 0 })),
    ],
};

async function run(name: string): Promise<void> {
    const all = files();
    const jobs = SCENARIOS[name](all);
    // Ordinary traffic: a local "chat" that answers every 20 ms; how late each answer is, is what a conversation would feel
    const server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const rtts: number[] = [];
    let probing = true;
    const probe = (async () => {
        // A request is due every 20 ms; how long after it was DUE its answer arrives is what a conversation would feel, so a held-up
        // thread counts for all the time it was late, not only for the request itself
        let due = performance.now();
        while (probing) {
            due += 20;
            const wait = due - performance.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            try {
                await (await fetch(`http://127.0.0.1:${port}/`)).text();
                rtts.push(performance.now() - due);
            } catch {
                /* the probe never fails a run */
            }
        }
    })();
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    let peakRss = process.memoryUsage().rss;
    const rssTimer = setInterval(() => {
        peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }, 20);
    const cpu0 = process.cpuUsage();
    const t0 = Date.now();
    const loaded = new Map(Object.values(all).map((file) => [`https://files.example/${file.name}`, { bytes: file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer, type: file.mime }]));
    const outcomes: Record<string, number> = {};
    const walls: number[] = [];
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (jobs.length > 0) {
        await FileParser.withLoadedFiles(loaded, async () => {
            await Promise.all(
                jobs.map(async (job, i) => {
                    const started = Date.now();
                    const parsed = await (FileParser.parseFile as any)(`https://files.example/${job.file.name}`, job.file.mime, 50_000, {
                        owner: `person-${i % 4}`,
                        priority: job.background ? 'background' : 'interactive',
                    });
                    walls.push(Date.now() - started);
                    const key = parsed.outcome ?? (parsed.text && !/^\[(Couldn't|Failed)/.test(parsed.text) ? 'read' : 'unread');
                    outcomes[key] = (outcomes[key] ?? 0) + 1;
                })
            );
        });
    } else {
        await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    const wall = Date.now() - t0;
    await new Promise((resolve) => setTimeout(resolve, 300));
    probing = false;
    await probe;
    clearInterval(rssTimer);
    loop.disable();
    server.close();
    const cpu = process.cpuUsage(cpu0);
    const sorted = [...rtts].sort((a, b) => a - b);
    const q = (p: number) => +(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0).toFixed(1);
    let childPeak = 0;
    try {
        const { ParserPool } = await import('../services/filereading/ParserPool');
        childPeak = ParserPool.shared().stats().peakChildRssBytes;
    } catch {
        /* the code before the pool has none */
    }
    // The histogram counts the whole beat (10 ms); what is past it is the thread being held up
    const ms = (n: number) => +Math.max(0, n / 1e6 - 10).toFixed(1);
    console.log(
        JSON.stringify({
            scenario: name,
            code: existsSync(join(__dirname, '..', 'services', 'filereading')) ? 'with-parser-pool' : 'before',
            wallMs: wall,
            readsMs: walls.sort((a, b) => a - b),
            loopDelayMs: { p50: ms(loop.percentile(50)), p95: ms(loop.percentile(95)), p99: ms(loop.percentile(99)), max: ms(loop.max) },
            chatProbeMs: { n: rtts.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) },
            // The system's own high-water mark for this process (it sees a rise and fall between the timer's samples, and a synchronous read the timer could not sample
            // through), the larger of that and the sampled values. It counts from the start of the process, so the files loaded before the run are in it
            parentPeakRssMB: Math.round(Math.max(peakRss, process.resourceUsage().maxRSS * 1024) / 1048576),
            parentSampledRssMB: Math.round(peakRss / 1048576),
            parserPeakRssMB: Math.round(childPeak / 1048576),
            parentCpuMs: Math.round((cpu.user + cpu.system) / 1000),
            outcomes,
        })
    );
}

(async () => {
    const names = process.argv.slice(2);
    if (names[0] === 'prepare') {
        prepare();
        console.log(`made the files in ${DIR}`);
        process.exit(0);
    }
    const wanted = names.length ? names : Object.keys(SCENARIOS);
    for (const name of wanted) if (!SCENARIOS[name]) throw new Error(`unknown scenario ${name}`);
    if (wanted.length > 1) {
        const { spawnSync } = await import('node:child_process');
        for (const name of wanted) {
            const done = spawnSync(process.execPath, [...process.execArgv, process.argv[1], name], { stdio: 'inherit' });
            if (done.status !== 0) process.exit(done.status ?? 1);
        }
        process.exit(0);
    }
    try {
        await run(wanted[0]);
    } catch (error: any) {
        if (error?.code === 'ENOENT') {
            console.error('The made-up files are missing: run `npx tsx scripts/file-reading-load.ts prepare` first.');
            process.exit(1);
        }
        throw error;
    }
    process.exit(0);
})();
