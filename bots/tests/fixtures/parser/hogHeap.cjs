const keep = [];
process.stdin.resume();
setInterval(() => { const a = []; for (let i = 0; i < 2_000_000; i++) a.push({ i, s: 'x'.repeat(8) + i }); keep.push(a); }, 1);
