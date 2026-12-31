'use strict';
// Probe the limit inherited by a real pool child. Read the kernel's answer, never the requested flags.
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const line = readFileSync('/proc/self/limits', 'utf8')
    .split('\n')
    .find((row) => row.startsWith('Max data size'));
assert.match(line, /^Max data size\s+([1-9]\d*)\s+\1\s+bytes\s*$/);
if (require.main === module) {
    process.stdin.resume();
    process.stdin.on('end', () => process.stdout.write(JSON.stringify({ ok: true, output: { type: 'document', summary: line.trim() } }) + '\n'));
} else {
    // Preloaded on the normal executor for the image check. A missing build must fail the gate.
    assert.equal(process.argv[1], join(__dirname, '../dist/parser/bots/services/filereading/parserChild.js'));
    // A single external allocation beyond RLIMIT_DATA. Never fill a buffer or depend on a heap or RSS race.
    const hard = Number(line.trim().split(/\s+/).at(-2));
    Buffer.allocUnsafeSlow(hard + 1);
    throw new Error('the kernel permitted an over-limit allocation');
}
