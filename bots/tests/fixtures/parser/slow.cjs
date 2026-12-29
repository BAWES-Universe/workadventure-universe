const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
    setTimeout(() => {
        const output = { type: 'document', text: 'slow done', summary: 'slow' };
        process.stdout.write(JSON.stringify({ ok: true, output }) + '\n', () => process.exit(0));
    }, Number(process.env.SLOW_MS || 300));
});
