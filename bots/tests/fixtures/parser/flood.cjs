process.stdin.resume();
const chunk = 'x'.repeat(1024 * 1024);
const t = setInterval(() => { for (let i = 0; i < 8; i++) process.stdout.write(chunk); }, 1);
