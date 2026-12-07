/**
 * The parser process's program. It reads one file's bytes from its input, reads the file, writes the answer to its output and ends.
 * It has no secrets in its environment, no way to talk to the bot server but this one input and output, and nothing it is given is
 * ever fetched, written to disk or run.
 *
 * Input: 4 bytes (the job's length), 4 bytes (the file's length), the job as JSON, then the file's bytes.
 * Output: one JSON line: { ok: true, output } or { ok: false, outcome, message }.
 */
import { readDocument } from './DocumentReaders';
import { ReadRefusal, type ReadJob } from './types';

const MAX_JOB_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;

function done(answer: unknown): void {
    process.stdout.write(`${JSON.stringify(answer)}\n`, () => process.exit(0));
}

async function main(chunks: Buffer[]): Promise<void> {
    const all = Buffer.concat(chunks);
    if (all.length < 8) return done({ ok: false, outcome: 'crashed', message: 'no job was given' });
    const jobLength = all.readUInt32LE(0);
    const fileLength = all.readUInt32LE(4);
    if (jobLength > MAX_JOB_BYTES || fileLength > MAX_FILE_BYTES || all.length !== 8 + jobLength + fileLength) {
        return done({ ok: false, outcome: 'invalid', message: 'the job was not understood' });
    }
    const job = JSON.parse(all.subarray(8, 8 + jobLength).toString('utf8')) as ReadJob;
    const bytes = new Uint8Array(all.buffer, all.byteOffset + 8 + jobLength, fileLength);
    try {
        done({ ok: true, output: await readDocument(job, bytes) });
    } catch (error: any) {
        if (error instanceof ReadRefusal) return done({ ok: false, outcome: error.outcome, message: error.message });
        const message = String(error?.message || 'unknown error').slice(0, 300);
        // Out of room (a buffer, a string or the heap that would not fit) is the safety limit, not a damaged file
        if (/allocation failed|out of memory|Invalid (string|array|typed array) length|Cannot allocate|Array buffer allocation/i.test(message)) {
            return done({ ok: false, outcome: 'safety_limit', message: 'it needs more memory than is safe to use here' });
        }
        done({ ok: false, outcome: 'invalid', message });
    }
}

const chunks: Buffer[] = [];
let total = 0;
process.stdin.on('data', (chunk: Buffer) => {
    total += chunk.length;
    // Never more than the largest file and its job: a parent that sends more is wrong
    if (total > MAX_FILE_BYTES + MAX_JOB_BYTES + 8) process.exit(3);
    chunks.push(chunk);
});
process.stdin.on('end', () => {
    void main(chunks);
});
