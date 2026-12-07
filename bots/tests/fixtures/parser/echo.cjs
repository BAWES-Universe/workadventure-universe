// Answers with what it was given, to show exactly what reaches the process: its environment and its input.
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
    const all = Buffer.concat(chunks);
    const jobLength = all.readUInt32LE(0);
    const job = JSON.parse(all.subarray(8, 8 + jobLength).toString());
    const output = { type: 'document', text: JSON.stringify({ env: Object.keys(process.env).sort(), fileBytes: all.length - 8 - jobLength, job }), summary: 'echo' };
    process.stdout.write(JSON.stringify({ ok: true, output }) + '\n', () => process.exit(0));
});
